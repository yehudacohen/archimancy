import type { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { createHatchetWorkflowRuntimeFromClient } from './index.js';
import { bindLocalDevHatchetDispatchBarrier, bindLocalDevHatchetRuntimeDispatchBarrier, withLocalDevHatchetDispatch } from './local-dev-dispatch-barrier.js';

const issued = new WeakSet<object>();
/** @internal Request-local dispatch only; no provider or observation authority. */
type MaintainedRootStart = ReturnType<typeof createHatchetWorkflowRuntimeFromClient>['start'];
export interface LocalDevHatchetRootGateway { readonly start: (...args: Parameters<MaintainedRootStart>) => ReturnType<MaintainedRootStart>; }
/** @internal Build the gateway start facade and its exact-runtime barrier in
 * the same supplier module graph. A source/dist duplicate registry must never
 * silently leave the generated gateway unfenced. No client initialization,
 * credential lookup, SDK/context patch or engine/provider operation occurs.
 * Unselected qualification only; no package entrypoint exports. */
export function prepareLocalDevHatchetRootDispatch(client: HatchetClient) {
  const runtime = createHatchetWorkflowRuntimeFromClient(client);
  const barrier = bindLocalDevHatchetRuntimeDispatchBarrier(runtime);
  // Fence before durable gateway reservation. Accepted requests may finish
  // reservation/dispatch/persistence before the inner SDK fence is closed.
  const requestIdentity = {}, requests = bindLocalDevHatchetDispatchBarrier(requestIdentity), refusals = new WeakSet<object>();
  function withGatewayAdmission<T>(operation: (gateway: LocalDevHatchetRootGateway) => Promise<T>): Promise<T> {
    const state = requests.observation().state;
    if (state !== 'open') {
      const cause = new Error(state === 'closing' || state === 'closed' ? 'LOCAL_DEV_WORKFLOW_DISPATCH_CLOSED' : 'LOCAL_DEV_WORKFLOW_DISPATCH_FENCED');
      refusals.add(cause); return Promise.reject(cause);
    }
    return withLocalDevHatchetDispatch(requestIdentity, async () => {
      let active = true;
      const scoped: LocalDevHatchetRootGateway = Object.freeze<LocalDevHatchetRootGateway>({ start: (...args) => active
        ? runtime.start(...args) : Promise.reject(new Error('LOCAL_DEV_WORKFLOW_GATEWAY_REQUEST_SETTLED')) });
      try { return await operation(scoped); } finally { active = false; }
    });
  }
  const gateway: LocalDevHatchetRootGateway = Object.freeze<LocalDevHatchetRootGateway>({ start: (...args) => withGatewayAdmission(scoped => scoped.start(...args)) });
  let closing: Promise<ReturnType<typeof barrier.observation>> | undefined, fenceRevision = 0;
  const invalidate = () => { fenceRevision = Math.min(Number.MAX_SAFE_INTEGER, fenceRevision + 1); };
  const candidate = Object.freeze({
    kind: 'root-dispatch-candidate' as const,
    gateway,
    withGatewayAdmission,
    gatewayAdmissionObservation: requests.observation,
    isAdmissionRefusal: (cause: unknown) => typeof cause === 'object' && cause !== null && refusals.has(cause),
    observation: barrier.observation,
    acceptedRoots: barrier.acceptedRuns,
    reproveAcceptedRoots: barrier.reproveAcceptedRuns,
    fenceRevision: () => fenceRevision,
    fenceRoots: () => {
      if (requests.observation().state === 'open') invalidate();
      return requests.fence().then(() => barrier.fence());
    },
    resumeRoots: () => {
      const outer = requests.observation(), inner = barrier.observation();
      if (outer.state !== 'fenced' || inner.state !== 'fenced' || !outer.dispatchDrained || !inner.dispatchDrained) {
        throw new Error('LOCAL_DEV_WORKFLOW_DISPATCH_RESUME_UNCONFIRMED');
      }
      invalidate(); barrier.resume(); requests.resume();
    },
    closeDispatch: () => {
      if (!closing) { invalidate(); closing = requests.close().then(() => barrier.close()); }
      return closing;
    },
  });
  issued.add(candidate); return candidate;
}
export type LocalDevHatchetRootDispatch = ReturnType<typeof prepareLocalDevHatchetRootDispatch>;

/** @internal Exact local correspondence only, never currentness, engine-idle,
 * complete ingress or permission to replace/resume a worker. */
export function inspectLocalDevHatchetRootDispatch(candidate: LocalDevHatchetRootDispatch) {
  if (!issued.has(candidate)) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_DISPATCH_UNREGISTERED');
  return candidate;
}
