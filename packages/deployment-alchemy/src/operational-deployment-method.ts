import type {
  CapabilityEffectMethod,
  DeploymentJsonObject,
  EffectInvocationIdentity,
} from '@archimancy/deployment-contract';
import { defineCapabilityMethod, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import type { State } from 'alchemy/State/State';
import type { ConfigProvider } from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import type * as Layer from 'effect/Layer';
import { withApplicationAlchemyOperationalLease } from './deployment-lease.js';
import { admitApplicationAlchemyDeploymentOperation } from './operational-deployment-admission.js';
import { invokeApplicationAlchemyOperationalEffect } from './operational-effect-invocation.js';
import type { ApplicationAlchemyOperationalIdentity } from './operational-identity.js';
import { applicationAlchemyOperationalState } from './operational-state.js';
import { withApplicationAlchemyRuntime } from './runtime.js';

/** @internal Private execution services supplied to a selected provider method. */
export interface ApplicationAlchemyOperationalMethodRuntime<TProvider> {
  readonly value: TProvider;
  readonly stackKey: string;
  readonly state: Layer.Layer<State, never, never>;
  /** Current epoch/owner proof, including before provider-private effects outside run(). */
  assertCurrent(): Promise<void>;
  run<T>(effect: Effect.Effect<T, unknown, unknown>): Promise<T>;
}

type Admission = Omit<Parameters<typeof admitApplicationAlchemyDeploymentOperation>[0], 'lease' | 'effect' | 'inputDigest'>;
type AdmissionRequest = Admission & {
  readonly deployment: ApplicationAlchemyOperationalIdentity;
  readonly effect: EffectInvocationIdentity['effect'];
  readonly operationId: string;
  readonly inputDigest: string;
};
type IdentityAdmission = {
  /** Existing explicit-identity protocol callers already own their admission. */
  readonly identity: EffectInvocationIdentity;
  readonly admission?: never;
  readonly authorizeAdmission?: never;
} | {
  readonly identity?: never;
  /** Exact transition retained by the canonical coordinator, never a fresh retry ID. */
  readonly admission: Admission;
  /** Check current authority for this exact transition, plan, method and input. */
  readonly authorizeAdmission: (request: AdmissionRequest) => Promise<void>;
};

/**
 * @internal Execute a framework-selected deployment method using the existing
 * receipt/unknown-outcome protocol and one operational lease. This does not
 * select a provider, approve a plan or adopt legacy state. Callers supply the
 * exact admitted method/input and a current authority checker, not a boolean.
 */
export async function invokeApplicationAlchemyOperationalDeployment<TProvider>(options: {
  readonly deployment: ApplicationAlchemyOperationalIdentity;
  readonly stateRoot: string;
  readonly method: CapabilityEffectMethod<DeploymentJsonObject, DeploymentJsonObject, ApplicationAlchemyOperationalMethodRuntime<TProvider>>;
  readonly provider: TProvider;
  readonly input: DeploymentJsonObject;
  readonly expectedRevision: number;
  readonly configuration: ConfigProvider;
  readonly authorize: (request: { readonly identity: EffectInvocationIdentity; readonly operationId: string }) => Promise<void>;
} & IdentityAdmission) {
  if (Boolean(options.identity) === Boolean(options.admission)) {
    throw new Error('Deployment execution requires exactly one identity admission path.');
  }
  if (options.identity && (options.identity.effect.application !== options.deployment.application
    || options.identity.scope !== options.deployment.key)) {
    throw new Error('Deployment effect identity must name its operational application and scope.');
  }
  // Capture authority and private runtime configuration before asynchronous lease
  // admission; provider handles intentionally remain private, non-serialized data.
  const authorizeEffect = options.authorize;
  const configuration = options.configuration;
  const suppliedIdentity = options.identity
    ? Object.freeze({ ...options.identity, effect: Object.freeze({ ...options.identity.effect }) })
    : undefined;
  const method = defineCapabilityMethod(options.method);
  const deployment = Object.freeze({ ...options.deployment });
  const value = options.provider;
  const expectedRevision = options.expectedRevision;
  const stateRoot = options.stateRoot;
  const authorizeAdmission = options.authorizeAdmission;
  const admissionSource = options.admission ? Object.freeze({
    transitionId: options.admission.transitionId, implementationId: options.admission.implementationId,
    operation: options.admission.operation, planDigest: options.admission.planDigest,
    ...(options.admission.causalPrincipalId === undefined ? {} : { causalPrincipalId: options.admission.causalPrincipalId }),
  }) : undefined;
  const input: DeploymentJsonObject = JSON.parse(JSON.stringify(options.input));
  const admission = admissionSource ? Object.freeze({
    ...admissionSource,
    inputDigest: digestApplicationDeploymentValue(input),
    effect: Object.freeze({
      application: method.effect.identity.application, capability: method.effect.identity.capability,
      method: method.effect.identity.method, revision: method.effect.identity.revision,
    }),
  }) : undefined;
  const admissionRequest = admission ? Object.freeze({ ...admission, deployment, operationId: method.effect.authority.operationId }) : undefined;
  const checkAdmission = async () => {
    if (!admissionRequest || !authorizeAdmission) throw new Error('Deployment operation admission authority is required.');
    try { await authorizeAdmission(admissionRequest); }
    catch { throw new Error('Deployment operation admission authorization was denied.'); }
  };
  const authorize: typeof authorizeEffect = async request => {
    if (admission) await checkAdmission();
    await authorizeEffect(request);
  };
  // Schema callbacks are executable user/provider code. Capture the complete
  // admission, state root and authority callbacks before invoking any of them.
  if (admission) {
    try {
      if (!method.effect.input.validate(JSON.parse(JSON.stringify(input))).ok) throw new Error('Invalid');
    } catch { throw new Error('Provider effect input is invalid.'); }
  }
  if (suppliedIdentity) {
    try { await authorize({ identity: suppliedIdentity, operationId: method.effect.authority.operationId }); }
    catch { throw new Error('Deployment effect authorization was denied.'); }
  } else await checkAdmission();
  return withApplicationAlchemyOperationalLease({ stateRoot }, deployment, async lease => {
    // Lease acquisition may wait. Reauthorize before persisting any admission.
    if (admission) await checkAdmission();
    const identity = suppliedIdentity ?? (admission
      ? await admitApplicationAlchemyDeploymentOperation({ ...admission, lease })
      : undefined);
    if (!identity) throw new Error('Deployment operation identity is unavailable.');
    const state = applicationAlchemyOperationalState(lease);
    const scopedMethod: CapabilityEffectMethod<DeploymentJsonObject, DeploymentJsonObject, TProvider> = {
      effect: method.effect,
      // Runtime retirement is part of the admitted attempt, before its terminal
      // receipt. A failed finalizer or forgotten await must become unknown, not
      // leave a durable succeeded receipt merely because the method returned.
      invoke: (normalized, provider, invocation) => withApplicationAlchemyRuntime(async run => {
        const runtime: ApplicationAlchemyOperationalMethodRuntime<TProvider> = Object.freeze({
          value: provider, stackKey: lease.identity.key, state,
          assertCurrent: () => lease.assertCurrent(),
          run<T>(effect: Effect.Effect<T, unknown, unknown>): Promise<T> {
            // Register the entire step before the first authority await. A
            // detached step must not escape retirement while admission waits.
            return run(Effect.gen(function* () {
              yield* Effect.promise(() => lease.assertCurrent());
              yield* Effect.promise(() => authorize({ identity, operationId: method.effect.authority.operationId }));
              // Authority resolution may await external work and outlive this lease.
              yield* Effect.promise(() => lease.assertCurrent());
              const result = yield* effect;
              yield* Effect.promise(() => lease.assertCurrent());
              return result;
            }));
          },
        });
        return method.invoke(normalized, runtime, invocation);
      }, { state, configuration }),
    };
    const receipt = await invokeApplicationAlchemyOperationalEffect({
      lease, method: scopedMethod, provider: value, identity, input, expectedRevision, authorize,
    });
    try { await authorize({ identity, operationId: method.effect.authority.operationId }); }
    catch { throw new Error('Deployment effect result disclosure was denied.'); }
    return receipt;
  });
}
