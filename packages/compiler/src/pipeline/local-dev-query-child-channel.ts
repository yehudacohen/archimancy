import { localDevQueryRequestStep } from './local-dev-query-request-step.js';
import { tryLocalDevQueryRequestObservation } from './local-dev-query-request-observation.js';
import type { LocalDevQueryCompilerProducer } from './local-dev-query-compiler-boot.js';
import { localDevQueryRequestFailure as failure, readLocalDevQueryRootBodyRequest,readLocalDevQueryBodyRequest, readLocalDevQueryStageExchange, type LocalDevQueryStageExchange } from './local-dev-query-protocol.js';
import { localDevQueryProcessControl, localDevQueryProcessSession, readLocalDevQueryProcessControl, type LocalDevQueryProcessBoot } from './local-dev-query-process-protocol.js';
import type { LocalDevQueryStageFrame } from './local-dev-query-stage.js';

/** @internal Fixed entry's channel component. The injected callbacks are supplier
 * process transport/retirement only. Tests can exercise ordering without signals.
 * No graph, storage path, credential, lifecycle authority or cold completion is
 * accepted from a request. Independent own-process watchdog/retirement still
 * bounds a missing advance, blocked JS or context close in the real entry. */
export function createLocalDevQueryChildChannel(input: {
  readonly boot: LocalDevQueryProcessBoot; readonly owner: LocalDevQueryCompilerProducer;
  readonly send: (value: unknown) => Promise<void>; readonly retire: () => void;
}) {
  const { boot, owner, send, retire } = input, session = localDevQueryProcessSession(boot);
  let phase: 'open' | 'closing' | 'closed' | 'failed' = 'open', revision = 0;
  let active: ReturnType<typeof readLocalDevQueryBodyRequest>|ReturnType<typeof readLocalDevQueryRootBodyRequest>, pending: Promise<void> | undefined;
  let waiting: { readonly frame: LocalDevQueryStageFrame; readonly resolve: (value: LocalDevQueryStageExchange) => void; readonly reject: (cause: Error) => void } | undefined;
  let finish: () => void = () => {}, reject: (cause: Error) => void = () => {};
  const done = new Promise<void>((resolve, refuse) => { finish = resolve; reject = refuse; }); void done.catch(() => {});
  const fail = (cause?: unknown) => {
    if (phase === 'closed' || phase === 'failed') return;
    const reason = failure('exchange');
    if (cause !== undefined) Object.defineProperty(reason, 'cause', { value: cause });
    phase = 'failed'; waiting?.reject(reason); reject(reason);
    // The real entry signals only its own spawned group. No PID is in this data.
    retire();
  };
  const isClosing = () => phase === 'closing';
  const close = () => {
    phase = 'closing'; waiting?.reject(failure('closed'));
    const closeWork = async () => {
      await pending?.catch(() => {}); await owner.close();
      await send(localDevQueryProcessControl(boot, 'closed')); phase = 'closed'; finish();
    };
    void closeWork().catch(fail);
  };
  return Object.freeze({
    done,
    observation() { return Object.freeze({ state: phase, revision, busy: pending !== undefined, waitingForAdvance: waiting !== undefined }); },
    receive(value: unknown): void {
      if (phase !== 'open') { fail(); return; }
      if (readLocalDevQueryProcessControl(value, boot, 'close')) { close(); return; }
      if (waiting) {
        try { const held = waiting; const advance = readLocalDevQueryStageExchange(value, { ...held.frame, kind: 'advance-stage' }); waiting = undefined; held.resolve(advance); }
        catch { fail(); }
        return;
      }
      const request=boot.selection.rootModules?readLocalDevQueryRootBodyRequest(value,session,boot.selection.rootModules.length):readLocalDevQueryBodyRequest(value,session);
      if (!request || pending || request.revision !== revision + 1) { fail(); return; }
      revision = request.revision; active = request;
      const run = async () => {
        const reply = await owner.request(request, async step => {
          if (phase !== 'open') throw failure('closed');
          await send(localDevQueryRequestStep(request, step));
          if (phase !== 'open') throw failure('closed');
        });
        if (phase === 'open') {
          const observation = owner.observation().requestObservation;
          const timing = observation && tryLocalDevQueryRequestObservation(request, observation);
          if (timing) await send(timing);
          if (phase === 'open') await send(reply);
        }
      };
      // Install pending synchronously before yielding. Neither overlap nor a
      // synchronous owner throw can escape the fail-closed channel state.
      pending = Promise.resolve().then(run).catch(cause => { if (phase !== 'closing') fail(cause); }).finally(() => { active = undefined; pending = undefined; });
    },
    async staged(frame: LocalDevQueryStageFrame): Promise<LocalDevQueryStageExchange> {
      if (phase !== 'open' || !active || waiting || frame.nonce !== session.nonce || frame.binding !== session.binding
        || frame.revision !== active.revision || frame.sourceDigest !== active.sourceDigest) { fail(); throw failure('exchange'); }
      const advance = new Promise<LocalDevQueryStageExchange>((resolve, reject) => { waiting = { frame, resolve, reject }; });
      void advance.catch(() => {});
      try {
        // Listen BEFORE send: a fast parent may advance before send's callback.
        await send(frame); return await advance;
      } catch (cause) { if (!isClosing()) fail(cause); const reason = failure('exchange'); Object.defineProperty(reason, 'cause', { value: cause }); throw reason; }
      finally { waiting = undefined; }
    },
    refuse: fail,
  });
}
