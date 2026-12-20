/** @internal Local DEV prototype. A cooperative, exact-client/factory supplier
 * dispatch barrier, NOT an engine admission fence, worker-idle or authority
 * receipt. No entrypoint exports or generated/DEV controller select it yet. */
import { createLocalDevHatchetAcceptedRuns } from './local-dev-accepted-runs.js';

type TrackRequest = <T>(operation: () => Promise<T>, completion?: (value: T) => Promise<unknown>, root?: 'workflow-root') => Promise<T>;
/** @internal Only maintained dispatch continuations receive this per-call tracker. */
export type LocalDevHatchetDispatchTrack = TrackRequest;
interface Binding { admit<T>(use: (track: TrackRequest) => Promise<T>): Promise<T>; }
const bindings = new WeakMap<object, Binding>();
// Exact returned runtime -> its maintained dispatch identity. No SDK construction,
// credential read, public property, name lookup or cross-process registration.
const runtimeIdentities = new WeakMap<object, object>();

/** @internal Constructor-only registration. Wrappers/copies never inherit it. */
export function registerLocalDevHatchetRuntime<T extends object>(runtime: T, identity: object): T {
  if (runtimeIdentities.has(runtime)) throw new Error('LOCAL_DEV_WORKFLOW_RUNTIME_ALREADY_REGISTERED');
  runtimeIdentities.set(runtime, identity);
  return runtime;
}

/** @internal The future generated owner holds the returned runtime, not the
 * provider's hidden factory. Bind the same barrier before its first dispatch.
 * Registration supplies neither complete ingress nor provider history proof. */
export function bindLocalDevHatchetRuntimeDispatchBarrier(runtime: object) {
  const identity = runtimeIdentities.get(runtime);
  if (!identity) throw new Error('LOCAL_DEV_WORKFLOW_RUNTIME_UNREGISTERED');
  return bindLocalDevHatchetDispatchBarrier(identity);
}
// A later binding cannot retroactively account for earlier unbound requests.
// Weak identity bookkeeping only; raw SDK calls outside this seam remain unknown.
const unboundDispatch = new WeakSet<object>();
const direct: TrackRequest = operation => operation();
const increment = (value: number) => Math.min(Number.MAX_SAFE_INTEGER, value + 1);

/** @internal Bind once to the exact client or factory held by the future owner.
 * Never a name-based lookup or a credential/authority binding. All dispatch
 * sources and clients must still be proved by the owning compiler/provider. */
export function bindLocalDevHatchetDispatchBarrier(client: object) {
  if (bindings.has(client)) throw new Error('LOCAL_DEV_WORKFLOW_DISPATCH_ALREADY_BOUND');
  if (unboundDispatch.has(client)) throw new Error('LOCAL_DEV_WORKFLOW_DISPATCH_HISTORY_UNOBSERVED');
  const acceptedRuns = createLocalDevHatchetAcceptedRuns();
  let state: 'open' | 'fenced' | 'closing' | 'closed' = 'open';
  let acceptedCalls = 0, activeCalls = 0, activeRequests = 0, failedCalls = 0, failedRequests = 0;
  let drained: Promise<void> = Promise.resolve(), settle: () => void = () => {};
  const begin = () => { if (activeCalls + activeRequests === 0) drained = new Promise<void>(resolve => { settle = resolve; }); };
  const finish = () => { if (activeCalls + activeRequests === 0) settle(); };
  const observation = () => Object.freeze({ state, acceptedCalls, activeCalls, activeRequests, failedCalls, failedRequests,
    dispatchDrained: activeCalls + activeRequests === 0 });
  let closing: Promise<ReturnType<typeof observation>> | undefined;
  const binding: Binding = { admit<T>(use: (track: TrackRequest) => Promise<T>): Promise<T> {
    if (state !== 'open') return Promise.reject(new Error(state === 'closed' || state === 'closing' ? 'LOCAL_DEV_WORKFLOW_DISPATCH_CLOSED' : 'LOCAL_DEV_WORKFLOW_DISPATCH_FENCED'));
    begin(); activeCalls++; acceptedCalls = increment(acceptedCalls); let callOpen = true;
    const track: TrackRequest = (operation, completion, root) => {
      // A continuation of an already-admitted call may finish after fencing.
      // A saved tracker may not start new work after that call has settled.
      if (!callOpen) return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_DISPATCH_CALL_SETTLED'));
      const accepted = root === 'workflow-root' ? acceptedRuns.reserve() : undefined;
      activeRequests++;
      let pending: ReturnType<typeof operation>;
      try { pending = operation(); } catch (cause) { pending = Promise.reject(cause); }
      // Return the original SDK outcome/timing. Independently join its actual
      // settlement AND optional dispatch-reference completion, even if the
      // existing provider timeout has already rejected the caller. An SDK
      // runNoWait reference is not proof that its runId promise has settled.
      void Promise.resolve(pending).then(value => {
        accepted?.reference();
        return completion?.(value);
      }).then(value => {
        accepted?.identified(value);
        activeRequests--; finish();
      }, () => { accepted?.unconfirmed(); failedRequests = increment(failedRequests); activeRequests--; finish(); });
      return pending;
    };
    let pending: Promise<T>;
    try { pending = use(track); } catch (cause) { pending = Promise.reject(cause); }
    return pending.then(value => { callOpen = false; activeCalls--; finish(); return value; }, cause => {
      callOpen = false; failedCalls = increment(failedCalls); activeCalls--; finish(); throw cause;
    });
  } };
  bindings.set(client, binding);
  return Object.freeze({
    observation,
    // IDs are private bounded candidates for the selected provider's read. An
    // identified root remains unproved until operational materialization joins.
    acceptedRuns: acceptedRuns.observation,
    reproveAcceptedRuns: acceptedRuns.reprove,
    fence(): Promise<ReturnType<typeof observation>> {
      if (state === 'open') state = 'fenced';
      return drained.then(observation);
    },
    resume(): void {
      if (state !== 'fenced' || activeCalls + activeRequests !== 0) throw new Error('LOCAL_DEV_WORKFLOW_DISPATCH_RESUME_UNCONFIRMED');
      state = 'open';
    },
    close(): Promise<ReturnType<typeof observation>> {
      if (closing) return closing;
      state = 'closing';
      closing = drained.then(() => { state = 'closed'; return observation(); });
      return closing;
    },
  });
}

/** @internal A factory may issue fresh SDK clients per operation. Share only
 * its already-bound process-local barrier; never steal another owner's client.
 * This supplies no authority and cannot cover arbitrary SDK/engine ingress. */
export function inheritLocalDevHatchetDispatchBarrier(factory: object, client: object): void {
  const binding = bindings.get(factory);
  if (!binding) { unboundDispatch.add(client); return; }
  const previous = bindings.get(client);
  if (previous && previous !== binding) throw new Error('LOCAL_DEV_WORKFLOW_DISPATCH_BINDING_CONFLICT');
  if (!previous && unboundDispatch.has(client)) throw new Error('LOCAL_DEV_WORKFLOW_DISPATCH_HISTORY_UNOBSERVED');
  bindings.set(client, binding);
}

/** @internal Unbound clients use the existing operations unchanged. Result
 * observation/attach/cancel are intentionally outside this dispatch barrier. */
export function withLocalDevHatchetDispatch<T>(client: object, use: (track: TrackRequest) => Promise<T>): Promise<T> {
  const binding = bindings.get(client);
  if (binding) return binding.admit(use);
  unboundDispatch.add(client); return use(direct);
}
