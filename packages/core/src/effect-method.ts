import type { JsonObject } from './common.js';
import { defineEffectContract, type EffectContract, EffectContractError, type EffectInvocationIdentity, type EffectObservation } from './effect-contracts.js';

export interface CapabilityEffectContext {
  readonly identity: EffectInvocationIdentity;
  /** Framework epoch only; dependency fencing requires provider enforcement. */
  readonly frameworkEpoch: number;
}

/** Provider-authoring boundary; private clients are supplied only at invocation. */
export interface CapabilityEffectMethod<TInput extends object, TResult extends JsonObject, TProvider> {
  readonly effect: EffectContract<TInput, TResult>;
  invoke(input: TInput, provider: TProvider, context: CapabilityEffectContext): Promise<TResult>;
  observe?(identity: EffectInvocationIdentity, providerReceipt: string | undefined, provider: TProvider): Promise<EffectObservation<TResult>>;
  cancel?(identity: EffectInvocationIdentity, providerReceipt: string | undefined, provider: TProvider): Promise<void>;
}

export function defineCapabilityMethod<TInput extends object, TResult extends JsonObject, TProvider>(
  method: CapabilityEffectMethod<TInput, TResult, TProvider>,
): CapabilityEffectMethod<TInput, TResult, TProvider> {
  const effect = defineEffectContract(method.effect);
  if (typeof method.invoke !== 'function') throw new EffectContractError('EFFECT_IDENTITY_UNSTABLE', 'Capability effect requires an invocation method.');
  const needsObserver = effect.receipt.observation !== 'unsupported' || effect.retry.mode !== 'never'
    || effect.guarantees.some(guarantee => guarantee === 'receipted' || guarantee === 'idempotent');
  if (needsObserver && typeof method.observe !== 'function') {
    throw new EffectContractError('EFFECT_RETRY_UNSAFE', 'Declared effect guarantees require a provider observer.');
  }
  if ((effect.cancellation.mode === 'proven' && typeof method.cancel !== 'function')
    || (effect.cancellation.mode === 'unsupported' && method.cancel !== undefined)) {
    throw new EffectContractError('EFFECT_FENCE_UNSUPPORTED', 'Provider cancellation method does not match its declared contract.');
  }
  return Object.freeze({ ...method, effect });
}
