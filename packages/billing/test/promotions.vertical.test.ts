import {
  app,
  applicationGraphFor,
  postgres,
  trustedContext,
} from '@archimancy/archimancy';
import { validateApplicationGraph } from '@archimancy/core';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import {
  type ApplicationPaymentProvider,
  billingCatalogRecurringPrices,
  billingWithProvider,
  defineBillingPlanCatalog,
  PaymentProvider,
  Payments,
  startBillingSelfServiceCheckout,
  withPaymentReturnOrigin,
} from '../src/index.js';
import {
  createPaymentCoupon,
  createPaymentPromotionCode,
  listPaymentPromotionCodes,
  updatePaymentPromotionCode,
} from '../src/runtime.js';
import { bindApplicationPaymentProviderRuntime } from '../src/runtime-contract.js';

function minimalProvider(overrides?: Partial<ApplicationPaymentProvider>): ApplicationPaymentProvider {
  return bindApplicationPaymentProviderRuntime(
    {
      provider: 'minimal',
      kind: 'minimal',
      mode: 'simulated',
      capabilities: {
        checkout: true,
        portal: true,
        subscriptionChanges: false,
        scheduledChanges: false,
        meteredUsage: false,
      },
      startCheckout: async () => {
        throw new Error('unused');
      },
      openPortal: async () => {
        throw new Error('unused');
      },
      ...overrides,
    },
    { env: { ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'disabled' } },
  );
}

function buildApp(provider: ApplicationPaymentProvider) {
  const application = app('neutral-billing-promotions', {
    spec: type({ profile: "'local' | 'disabled'" }),
    status: type({ ready: 'boolean' }),
  });
  const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
  const CustomPayments = PaymentProvider.named('custom-payments');
  application.database.postgres('application', {
    schema: {},
    access: postgres.rls({ context: PrincipalScope, column: 'principalScope', default: 'global' }),
  });
  application.profile(application.installation.spec, 'profile')
    .provide(CustomPayments)
    .local(() => provider)
    .disabled(() => Payments.disabled())
    .exhaustive();
  const Billing = application.include(billingWithProvider(CustomPayments));
  return { application, Billing };
}

describe('Billing runtime promotion primitives', () => {
  it('registers promotion operations, compiles cleanly into the graph, and fails clearly when unsupported', async () => {
    const { application, Billing } = buildApp(minimalProvider());
    const graph = applicationGraphFor(application.composition);
    expect(graph && validateApplicationGraph(graph)).toEqual([]);

    expect(typeof Billing.createCoupon).toBe('function');
    expect(typeof Billing.createPromotionCode).toBe('function');
    expect(typeof Billing.updatePromotionCode).toBe('function');
    expect(typeof Billing.deactivatePromotionCode).toBe('function');
    expect(typeof Billing.listPromotionCodes).toBe('function');

    expect(PaymentProvider.callableRuntime?.operations).toMatchObject({
      createCoupon: { module: '@archimancy/billing/runtime', export: 'createPaymentCoupon' },
      createPromotionCode: { module: '@archimancy/billing/runtime', export: 'createPaymentPromotionCode' },
      updatePromotionCode: { module: '@archimancy/billing/runtime', export: 'updatePaymentPromotionCode' },
      listPromotionCodes: { module: '@archimancy/billing/runtime', export: 'listPaymentPromotionCodes' },
    });

    const disabledEnv = { ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'disabled' };
    await expect(createPaymentCoupon({ duration: 'once', percentOff: 10 }, disabledEnv)).rejects.toThrow(/unavailable|disabled/iu);
    await expect(createPaymentPromotionCode({ couponId: 'c1', code: 'X' }, disabledEnv)).rejects.toThrow(/unavailable|disabled/iu);
    await expect(updatePaymentPromotionCode({ promotionCodeId: 'p1', active: false }, disabledEnv)).rejects.toThrow(/unavailable|disabled/iu);
    await expect(listPaymentPromotionCodes({}, disabledEnv)).rejects.toThrow(/unavailable|disabled/iu);
  });

  it('forwards promotion methods through withPaymentReturnOrigin and supports custom provider implementations', async () => {
    const calls: unknown[] = [];
    const custom = minimalProvider({
      async createCoupon(input) {
        calls.push(['createCoupon', input]);
        return { provider: 'custom', id: 'c_1', duration: input.duration, timesRedeemed: 0, valid: true, livemode: false, metadata: {} };
      },
      async createPromotionCode(input) {
        calls.push(['createPromotionCode', input]);
        return { provider: 'custom', id: 'p_1', code: input.code, couponId: input.couponId, active: true, timesRedeemed: 0, livemode: false, metadata: {} };
      },
      async updatePromotionCode(input) {
        calls.push(['updatePromotionCode', input]);
        return { provider: 'custom', id: input.promotionCodeId, code: 'SAVE10', couponId: 'c_1', active: input.active ?? true, timesRedeemed: 0, livemode: false, metadata: input.metadata ?? {} };
      },
      async listPromotionCodes(input) {
        calls.push(['listPromotionCodes', input]);
        return [];
      },
    });
    const wrapped = withPaymentReturnOrigin(custom, 'https://app.example.test');
    const { application } = buildApp(custom);
    const graph = applicationGraphFor(application.composition);
    expect(graph && validateApplicationGraph(graph)).toEqual([]);

    await wrapped.createCoupon?.({ duration: 'once', percentOff: 10 });
    await wrapped.createPromotionCode?.({ couponId: 'c_1', code: 'SAVE10' });
    await wrapped.updatePromotionCode?.({ promotionCodeId: 'p_1', active: false, metadata: { by: 'admin' } });
    await wrapped.listPromotionCodes?.({ couponId: 'c_1' });

    expect(calls).toEqual([
      ['createCoupon', { duration: 'once', percentOff: 10 }],
      ['createPromotionCode', { couponId: 'c_1', code: 'SAVE10' }],
      ['updatePromotionCode', { promotionCodeId: 'p_1', active: false, metadata: { by: 'admin' } }],
      ['listPromotionCodes', { couponId: 'c_1' }],
    ]);
  });

  it('forwards promotionCodeId and allowPromotionCodes through startBillingSelfServiceCheckout and rejects combining both', async () => {
    const catalog = defineBillingPlanCatalog({
      version: 1,
      namespace: 'promo-ss',
      defaultPlanId: 'free',
      plans: [
        { id: 'free', name: 'Free', subject: 'workspace', price: null, limits: {}, features: {} },
        {
          id: 'pro',
          name: 'Pro',
          subject: 'workspace',
          price: {
            currency: 'usd',
            base: { month: 2000, year: 20000 },
          },
          limits: {},
          features: {},
          promotion: {
            name: 'Launch',
            intervals: ['month'],
            window: { startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z' },
            eligibility: 'new-subscribers',
            benefit: { kind: 'percent', percentOff: 20, duration: { kind: 'once' } },
          },
        },
      ],
    });
    const received: Record<string, unknown>[] = [];
    const billing = {
      startCheckout: async (input: Record<string, unknown>) => {
        received.push(input);
        return { provider: 'mock', providerCheckoutId: 'cs_1', mode: 'test' as const, url: 'https://checkout.test/1' };
      },
      openBillingPortal: async () => {
        throw new Error('unused');
      },
    };
    const baseLookupKey = billingCatalogRecurringPrices(catalog).find(
      candidate => candidate.planId === 'pro' && candidate.component === 'base' && candidate.interval === 'month',
    )?.lookupKey;
    if (!baseLookupKey) throw new Error('Expected base monthly lookup key.');
    const baseOptions = {
      billing,
      catalog,
      subject: 'workspace',
      principalScope: 'workspace:1',
      currentSubscription: null,
      now: () => new Date('2026-06-01T00:00:00.000Z'),
      request: { intentId: 'intent-1', plan: baseLookupKey, returnTo: '/billing' },
    };

    await startBillingSelfServiceCheckout({ ...baseOptions, promotionCodeId: 'promo_runtime_1' });
    await startBillingSelfServiceCheckout({ ...baseOptions, allowPromotionCodes: true });
    await expect(
      startBillingSelfServiceCheckout({ ...baseOptions, promotionCodeId: 'promo_runtime_1', allowPromotionCodes: true }),
    ).rejects.toThrow(/cannot combine/u);
    await expect(
      startBillingSelfServiceCheckout({ ...baseOptions, promotionCodeId: 'promo/bad' }),
    ).rejects.toThrow(/promotionCodeId/u);

    expect(received[0]).toMatchObject({ promotionCodeId: 'promo_runtime_1' });
    expect(received[0]?.promotion).toBeUndefined();
    expect(received[1]).toMatchObject({ allowPromotionCodes: true });
    expect(received[1]?.promotion).toBeUndefined();
  });

  it('preserves a plan trial offer when promotionCodeId or allowPromotionCodes is supplied', async () => {
    const trialCatalog = defineBillingPlanCatalog({
      version: 1,
      namespace: 'promo-trial-ss',
      defaultPlanId: 'free',
      plans: [
        { id: 'free', name: 'Free', subject: 'workspace', price: null, limits: {}, features: {} },
        {
          id: 'pro',
          name: 'Pro',
          subject: 'workspace',
          price: {
            currency: 'usd',
            base: { month: 2000, year: 20000 },
          },
          limits: {},
          features: {},
          promotion: {
            name: 'Free Trial',
            intervals: ['month'],
            window: { startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z' },
            eligibility: 'new-subscribers',
            benefit: { kind: 'trial', days: 14 },
          },
        },
      ],
    });
    const received: Record<string, unknown>[] = [];
    const billing = {
      startCheckout: async (input: Record<string, unknown>) => {
        received.push(input);
        return { provider: 'mock', providerCheckoutId: 'cs_trial', mode: 'test' as const, url: 'https://checkout.test/trial' };
      },
      openBillingPortal: async () => {
        throw new Error('unused');
      },
    };
    const baseLookupKey = billingCatalogRecurringPrices(trialCatalog).find(
      candidate => candidate.planId === 'pro' && candidate.component === 'base' && candidate.interval === 'month',
    )?.lookupKey;
    if (!baseLookupKey) throw new Error('Expected base monthly lookup key.');
    const baseOptions = {
      billing,
      catalog: trialCatalog,
      subject: 'workspace',
      principalScope: 'workspace:trial',
      currentSubscription: null,
      now: () => new Date('2026-06-01T00:00:00.000Z'),
      request: { intentId: 'intent-trial', plan: baseLookupKey, returnTo: '/billing' },
    };

    await startBillingSelfServiceCheckout({ ...baseOptions, promotionCodeId: 'promo_runtime_trial' });
    await startBillingSelfServiceCheckout({ ...baseOptions, allowPromotionCodes: true });

    expect(received[0]).toMatchObject({
      promotionCodeId: 'promo_runtime_trial',
      promotion: { benefit: { kind: 'trial', days: 14 } },
    });
    expect(received[1]).toMatchObject({
      allowPromotionCodes: true,
      promotion: { benefit: { kind: 'trial', days: 14 } },
    });
  });
});
