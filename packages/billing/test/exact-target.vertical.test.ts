// typecast-file-boundary: Exact-target fixtures enumerate literal protocol states after schema validation.
import { describe, expect, it } from 'vitest';
import {
  applicationBillingSubscriptionEffectObservationSchema,
  applicationBillingSubscriptionExactCancellationInputSchema,
  applicationBillingSubscriptionExactChangeInputSchema,
} from '../src/contracts.js';
import {
  assertBillingSubscriptionRevision,
  assertBillingSubscriptionTarget,
  type BillingSubscriptionTarget,
  billingSubscriptionEffectIdentity,
  billingSubscriptionEffectPayloadDigest,
  billingSubscriptionGeneration,
  billingSubscriptionIntentEffectIdentity,
} from '../src/index.js';

const target: BillingSubscriptionTarget = {
  subscriptionId: 'subscription-1',
  principalScope: 'tenant-1',
  provider: 'local',
  providerSubscriptionId: 'provider-subscription-1',
  generation: '7',
};

describe('exact billing subscription target', () => {
  it('keeps the retained identity stable while new effects follow logical intent identity', () => {
    expect(billingSubscriptionEffectIdentity(target, 'change', { plan: 'pro', timing: 'periodEnd' }))
      .toBe(billingSubscriptionEffectIdentity(target, 'change', { timing: 'periodEnd', plan: 'pro' }));
    expect(billingSubscriptionEffectIdentity(target, 'change', { plan: 'pro', timing: 'periodEnd' }))
      .not.toBe(billingSubscriptionEffectIdentity({ ...target, generation: '8' }, 'change', { plan: 'pro', timing: 'periodEnd' }));
    expect(billingSubscriptionEffectIdentity(target, 'change', { plan: 'pro', timing: 'periodEnd' }))
      .not.toBe(billingSubscriptionEffectIdentity(target, 'cancel', { timing: 'periodEnd' }));
    expect(billingSubscriptionIntentEffectIdentity('intent-1')).toBe(billingSubscriptionIntentEffectIdentity('intent-1'));
    expect(billingSubscriptionIntentEffectIdentity('intent-1')).not.toBe(billingSubscriptionIntentEffectIdentity('intent-2'));
    expect(billingSubscriptionEffectPayloadDigest('change', { plan: 'pro', timing: 'periodEnd' }))
      .toBe(billingSubscriptionEffectPayloadDigest('change', { timing: 'periodEnd', plan: 'pro' }));
    expect(() => billingSubscriptionIntentEffectIdentity('')).toThrow(/must not be empty/);
  });

  it('validates the public logical intent and expected revision boundary', () => {
    const change = { intentId: 'intent-1', expectedRevision: '42', target, plan: 'pro', timing: 'immediate' as const };
    expect(applicationBillingSubscriptionExactChangeInputSchema.assert(change)).toEqual(change);
    expect(applicationBillingSubscriptionExactCancellationInputSchema.assert({ intentId: 'intent-2', expectedRevision: '43', target, timing: 'periodEnd' })).toMatchObject({ intentId: 'intent-2' });
    expect(() => applicationBillingSubscriptionExactChangeInputSchema.assert({ ...change, intentId: '' })).toThrow();
    expect(() => assertBillingSubscriptionRevision('42', { revision: '42' })).not.toThrow();
    expect(() => assertBillingSubscriptionRevision('41', { revision: '42' })).toThrow(/stale or mismatched/);
  });

  it('rejects missing, wrong-scope, provider, replacement, and stale-generation targets before provider admission', () => {
    expect(() => assertBillingSubscriptionTarget(target, undefined)).toThrow(/does not exist/);
    for (const field of ['principalScope', 'provider', 'providerSubscriptionId', 'generation'] as const) {
      expect(() => assertBillingSubscriptionTarget(target, { ...target, [field]: `${target[field]}-wrong` })).toThrow(/stale or mismatched/);
    }
    expect(() => assertBillingSubscriptionTarget(target, { ...target, subscriptionId: 'replacement' })).toThrow(/stale or mismatched/);
  });

  it('validates reauthorized same-effect observations as a closed public protocol', () => {
    expect(applicationBillingSubscriptionEffectObservationSchema.assert({
      effectId: billingSubscriptionEffectIdentity(target, 'cancel', { timing: 'periodEnd' }),
      intentId: 'intent-1',
      expectedRevision: '42',
      operation: 'cancel',
      state: 'applied',
      dispatchState: 'provider_outcome',
      target,
      providerReference: target.providerSubscriptionId,
      effectiveAt: '2026-09-13T00:00:00.000Z',
    })).toMatchObject({ state: 'applied', target });
    expect(() => applicationBillingSubscriptionEffectObservationSchema.assert({
      effectId: 'effect-1',
      operation: 'cancel',
      state: 'applied',
      target: { ...target, generation: '' },
    })).toThrow();
  });

  it('migrates retained generations and advances only on provider identity replacement', () => {
    expect(billingSubscriptionGeneration(undefined)).toBe('1');
    expect(billingSubscriptionGeneration('7')).toBe('7');
    expect(billingSubscriptionGeneration('7', true)).toBe('8');
    expect(billingSubscriptionGeneration('bad', true)).toBe('2');
  });

  it('keeps the public receipt protocol explicit about dispatch knowledge', () => {
    for (const dispatchState of ['reserved', 'dispatch_started', 'provider_outcome'] as const) {
      expect(applicationBillingSubscriptionEffectObservationSchema.assert({
        effectId: billingSubscriptionEffectIdentity(target, 'change', { plan: 'pro', timing: 'immediate' }),
        operation: 'change',
        state: dispatchState === 'provider_outcome' ? 'unknown' : 'pending',
        dispatchState,
        target,
      })).toMatchObject({ dispatchState });
    }
  });
});
