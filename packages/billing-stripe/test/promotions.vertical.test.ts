import { createHash } from 'node:crypto';
import type { BillingCheckoutPromotion } from '@archimancy/billing';
import { StripePayments } from '@archimancy/billing-stripe';
import { describe, expect, it } from 'vitest';

function makeFetch(handler: (request: Request) => Promise<Response>): typeof fetch {
  return Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => handler(new Request(input, init)),
    { preconnect: () => {} },
  );
}

function makeStripe(sandbox: boolean, handler: (request: Request) => Promise<Response>, clock = () => new Date('2026-06-01T00:00:00.000Z')) {
  if (sandbox) {
    return StripePayments.fromSandbox(
      {
        environment: 'test',
        apiKey: 'sk_test_fixture123456',
        publishableKey: 'pk_test_fixture123456',
        webhookSecret: 'whsec_fixture123456',
      },
      { fetch: makeFetch(handler), clock },
    );
  }
  return StripePayments.fromSecret({
    endpoint: 'https://api.stripe.test/v1',
    secrets: {
      apiKey: { name: 'stripe', key: 'apiKey' },
      webhookSecret: { name: 'stripe', key: 'webhookSecret' },
    },
    resolveSecret: async (ref) => (ref.key === 'apiKey' ? 'sk_live_fixture' : 'whsec_live_fixture'),
    fetch: makeFetch(handler),
    clock,
  });
}

function liveCheckoutOffer(): BillingCheckoutPromotion {
  return {
    catalog: 'notes_v1',
    planId: 'pro',
    name: 'Launch Discount',
    interval: 'month',
    currency: 'usd',
    window: {
      startsAt: '2026-05-01T00:00:00.000Z',
      endsAt: '2026-07-01T00:00:00.000Z',
    },
    eligibility: 'new-subscribers',
    benefit: { kind: 'percent', percentOff: 25, duration: { kind: 'periods', periods: 3 } },
  };
}

function expectedLiveDiscount(offer: BillingCheckoutPromotion) {
  const redeemBy = Date.parse(offer.window.endsAt) / 1000;
  const terms = {
    name: offer.name,
    duration: 'repeating',
    duration_in_months: 3,
    percent_off: 25,
    amount_off: null,
    currency: null,
    redeem_by: redeemBy,
  };
  const digest = createHash('sha256')
    .update(JSON.stringify([offer.catalog, offer.planId, offer.interval, offer.window.startsAt, offer.eligibility, terms]))
    .digest('hex');
  return {
    couponId: `archimancy_launch_${digest.slice(0, 32)}`,
    code: `LAUNCH-${digest.slice(0, 20).toUpperCase()}`,
    productId: `archimancy_${offer.catalog}_${offer.planId}_base`,
    terms,
    metadata: {
      archimancy_catalog: offer.catalog,
      archimancy_plan_id: offer.planId,
      archimancy_promotion_key: digest,
    },
  };
}

describe('Stripe runtime coupons and promotion codes', () => {
  it('applies promotions in live-mode startCheckout and fails closed on livemode mismatch', async () => {
    const offer = liveCheckoutOffer();
    const discount = expectedLiveDiscount(offer);
    let couponLivemode = true;
    let promotionLivemode = true;
    let checkoutLivemode = true;
    let checkoutBody = '';

    const provider = makeStripe(false, async (request) => {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/v1/subscriptions') {
        return Response.json({ data: [] });
      }
      if (request.method === 'GET' && url.pathname === '/v1/prices') {
        return Response.json({
          data: [{
            id: 'price_live_base',
            product: discount.productId,
            currency: 'usd',
            unit_amount: 2000,
            recurring: { interval: 'month', interval_count: 1 },
            active: true,
            livemode: true,
            metadata: {
              archimancy_catalog: offer.catalog,
              archimancy_plan_id: offer.planId,
              archimancy_price_component: 'base',
            },
          }],
        });
      }
      if (request.method === 'GET' && url.pathname === `/v1/coupons/${discount.couponId}`) {
        return Response.json({
          id: discount.couponId,
          livemode: couponLivemode,
          valid: true,
          ...discount.terms,
          applies_to: { products: [discount.productId] },
          metadata: discount.metadata,
        });
      }
      if (request.method === 'GET' && url.pathname === '/v1/promotion_codes') {
        return Response.json({
          data: [{
            id: 'promo_live_1',
            livemode: promotionLivemode,
            active: true,
            code: discount.code,
            expires_at: discount.terms.redeem_by,
            // Legacy top-level coupon shape is supported alongside modern promotion.coupon.
            coupon: { id: discount.couponId },
            restrictions: { first_time_transaction: true },
            metadata: discount.metadata,
          }],
        });
      }
      if (request.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
        checkoutBody = await request.text();
        return Response.json({
          id: 'cs_live_1',
          url: 'https://checkout.stripe.test/cs_live_1',
          customer: 'cus_live_1',
          livemode: checkoutLivemode,
        });
      }
      throw new Error(`Unexpected Stripe request: ${request.method} ${url.pathname}`);
    });

    const session = await provider.startCheckout({
      principalScope: 'workspace:alpha',
      plan: 'pro',
      items: [{ price: 'pro_month_base', quantity: 1 }],
      promotion: offer,
      returnTo: 'https://app.example.test/billing',
      idempotencyKey: 'chk-live-1',
    });
    expect(session).toMatchObject({ provider: 'stripe', mode: 'live', providerCheckoutId: 'cs_live_1' });
    expect(new URLSearchParams(checkoutBody).get('discounts[0][promotion_code]')).toBe('promo_live_1');

    couponLivemode = false;
    await expect(provider.startCheckout({
      principalScope: 'workspace:alpha',
      plan: 'pro',
      items: [{ price: 'pro_month_base', quantity: 1 }],
      promotion: offer,
      returnTo: 'https://app.example.test/billing',
      idempotencyKey: 'chk-live-2',
    })).rejects.toThrow(/coupon livemode/u);
    couponLivemode = true;

    promotionLivemode = false;
    await expect(provider.startCheckout({
      principalScope: 'workspace:alpha',
      plan: 'pro',
      items: [{ price: 'pro_month_base', quantity: 1 }],
      promotion: offer,
      returnTo: 'https://app.example.test/billing',
      idempotencyKey: 'chk-live-3',
    })).rejects.toThrow(/promotion code livemode/u);
    promotionLivemode = true;

    checkoutLivemode = false;
    await expect(provider.startCheckout({
      principalScope: 'workspace:alpha',
      plan: 'pro',
      items: [{ price: 'pro_month_base', quantity: 1 }],
      promotion: offer,
      returnTo: 'https://app.example.test/billing',
      idempotencyKey: 'chk-live-4',
    })).rejects.toThrow(/did not return a live checkout session/u);
  });

  it('creates coupons and promotion codes, toggles active state, and lists both modern and legacy shapes', async () => {
    const requests: { method: string; path: string; search: string; body: string; idempotencyKey: string | null }[] = [];
    const provider = makeStripe(false, async (request) => {
      const url = new URL(request.url);
      const body = request.method === 'POST' ? await request.text() : '';
      requests.push({
        method: request.method,
        path: url.pathname,
        search: url.search,
        body,
        idempotencyKey: request.headers.get('idempotency-key'),
      });
      if (request.method === 'POST' && url.pathname === '/v1/coupons') {
        const params = new URLSearchParams(body);
        return Response.json({
          id: params.get('id') ?? 'coupon_1',
          name: params.get('name'),
          duration: params.get('duration'),
          duration_in_months: params.get('duration_in_months') ? Number(params.get('duration_in_months')) : null,
          percent_off: params.get('percent_off') ? Number(params.get('percent_off')) : null,
          amount_off: params.get('amount_off') ? Number(params.get('amount_off')) : null,
          currency: params.get('currency'),
          max_redemptions: params.get('max_redemptions') ? Number(params.get('max_redemptions')) : null,
          times_redeemed: 0,
          valid: true,
          livemode: true,
          metadata: { campaign: params.get('metadata[campaign]') ?? '' },
        });
      }
      if (request.method === 'POST' && url.pathname === '/v1/promotion_codes') {
        const params = new URLSearchParams(body);
        return Response.json({
          id: 'promo_new_1',
          code: params.get('code'),
          active: params.get('active') !== 'false',
          times_redeemed: 0,
          max_redemptions: Number(params.get('max_redemptions')),
          expires_at: Number(params.get('expires_at')),
          promotion: { type: 'coupon', coupon: params.get('promotion[coupon]') },
          restrictions: {
            first_time_transaction: params.get('restrictions[first_time_transaction]') === 'true',
            minimum_amount: Number(params.get('restrictions[minimum_amount]')),
            minimum_amount_currency: params.get('restrictions[minimum_amount_currency]'),
          },
          livemode: true,
          metadata: { tier: 'founder' },
        });
      }
      if (request.method === 'POST' && url.pathname === '/v1/promotion_codes/promo_new_1') {
        const params = new URLSearchParams(body);
        return Response.json({
          id: 'promo_new_1',
          code: 'WELCOME20',
          active: params.get('active') === 'true',
          times_redeemed: 3,
          promotion: { type: 'coupon', coupon: 'coupon_pct' },
          livemode: true,
          metadata: { reason: params.get('metadata[reason]') ?? '' },
        });
      }
      if (request.method === 'GET' && url.pathname === '/v1/promotion_codes') {
        return Response.json({
          data: [
            {
              id: 'promo_modern',
              code: 'MODERN10',
              active: true,
              times_redeemed: 1,
              promotion: { type: 'coupon', coupon: { id: 'coupon_modern' } },
              livemode: true,
              metadata: {},
            },
            {
              id: 'promo_legacy',
              code: 'LEGACY10',
              active: false,
              times_redeemed: 2,
              coupon: 'coupon_legacy',
              livemode: true,
              metadata: { source: 'import' },
            },
          ],
        });
      }
      throw new Error(`Unexpected request: ${request.method} ${url.pathname}`);
    });

    const percentCoupon = await provider.createCoupon?.({
      id: 'coupon_pct',
      name: 'Welcome 20%',
      duration: 'repeating',
      durationInMonths: 3,
      percentOff: 20,
      maxRedemptions: 50,
      metadata: { campaign: 'spring' },
    });
    expect(percentCoupon).toEqual({
      provider: 'stripe',
      id: 'coupon_pct',
      name: 'Welcome 20%',
      duration: 'repeating',
      durationInMonths: 3,
      percentOff: 20,
      maxRedemptions: 50,
      timesRedeemed: 0,
      valid: true,
      livemode: true,
      metadata: { campaign: 'spring' },
    });

    const fixedCoupon = await provider.createCoupon?.({
      duration: 'once',
      amountOff: 1500,
      currency: 'USD',
      metadata: { campaign: 'fixed' },
      idempotencyKey: 'fixed-key-1',
    });
    expect(fixedCoupon).toMatchObject({ amountOff: 1500, currency: 'usd', duration: 'once', livemode: true });
    expect(requests[1]?.idempotencyKey).toBe('fixed-key-1');

    const createdPromo = await provider.createPromotionCode?.({
      couponId: 'coupon_pct',
      code: 'WELCOME20',
      active: true,
      maxRedemptions: 25,
      expiresAt: '2026-12-31T23:59:59.000Z',
      firstTimeTransaction: true,
      minimumAmount: 5000,
      minimumAmountCurrency: 'USD',
      metadata: { tier: 'founder' },
    });
    expect(createdPromo).toMatchObject({
      provider: 'stripe',
      id: 'promo_new_1',
      code: 'WELCOME20',
      couponId: 'coupon_pct',
      active: true,
      maxRedemptions: 25,
      firstTimeTransaction: true,
      minimumAmount: 5000,
      minimumAmountCurrency: 'usd',
      livemode: true,
    });

    const deactivated = await provider.updatePromotionCode?.({
      promotionCodeId: 'promo_new_1',
      active: false,
      metadata: { reason: 'paused' },
    });
    const reactivated = await provider.updatePromotionCode?.({
      promotionCodeId: 'promo_new_1',
      active: true,
      metadata: { reason: 'resumed' },
    });
    expect(deactivated).toMatchObject({ id: 'promo_new_1', active: false, timesRedeemed: 3, metadata: { reason: 'paused' } });
    // Mutable updates without explicit idempotencyKey use fresh keys so toggles never replay stale state.
    expect(requests[3]?.idempotencyKey).not.toBe(requests[4]?.idempotencyKey);
    expect(reactivated).toMatchObject({ id: 'promo_new_1', active: true, metadata: { reason: 'resumed' } });

    const listed = await provider.listPromotionCodes?.({ code: 'MODERN10', couponId: 'coupon_modern', active: true, limit: 10 });
    expect(listed).toEqual([
      {
        provider: 'stripe',
        id: 'promo_modern',
        code: 'MODERN10',
        couponId: 'coupon_modern',
        active: true,
        timesRedeemed: 1,
        livemode: true,
        metadata: {},
      },
      {
        provider: 'stripe',
        id: 'promo_legacy',
        code: 'LEGACY10',
        couponId: 'coupon_legacy',
        active: false,
        timesRedeemed: 2,
        livemode: true,
        metadata: { source: 'import' },
      },
    ]);
    expect(requests[5]?.search).toBe('?limit=10&code=MODERN10&coupon=coupon_modern&active=true');
  });

  it('rejects invalid inputs and livemode mismatches on coupon and promotion code operations', async () => {
    const provider = makeStripe(false, async (request) => {
      const url = new URL(request.url);
      if (url.pathname === '/v1/coupons') {
        return Response.json({ id: 'c_bad', duration: 'once', valid: true, livemode: false, metadata: {} });
      }
      if (url.pathname === '/v1/promotion_codes') {
        return Response.json({
          data: [{ id: 'p_bad', code: 'BAD', active: true, promotion: { type: 'coupon', coupon: 'c_bad' }, livemode: false, metadata: {} }],
        });
      }
      return Response.json({}, { status: 404 });
    });

    await expect(provider.createCoupon?.({ duration: 'once', percentOff: 0 })).rejects.toThrow(/percentOff/u);
    await expect(provider.createCoupon?.({ duration: 'once', percentOff: 101 })).rejects.toThrow(/percentOff/u);
    await expect(provider.createCoupon?.({ duration: 'once', amountOff: -5, currency: 'usd' })).rejects.toThrow(/amountOff/u);
    await expect(provider.createCoupon?.({ duration: 'once', amountOff: 500 })).rejects.toThrow(/currency/u);
    await expect(provider.createCoupon?.({ duration: 'once', percentOff: 10, amountOff: 100, currency: 'usd' })).rejects.toThrow(/exactly one/u);
    await expect(provider.createCoupon?.({ duration: 'repeating', percentOff: 10 })).rejects.toThrow(/durationInMonths/u);
    await expect(provider.createCoupon?.({ duration: 'once', durationInMonths: 2, percentOff: 10 })).rejects.toThrow(/only valid when duration is repeating/u);
    await expect(provider.createPromotionCode?.({ couponId: ' ', code: 'X' })).rejects.toThrow(/couponId/u);
    await expect(provider.createPromotionCode?.({ couponId: 'c1', code: ' ' })).rejects.toThrow(/non-empty/u);
    await expect(provider.createPromotionCode?.({ couponId: 'c1', code: 'X', minimumAmount: 100 })).rejects.toThrow(/together/u);
    await expect(provider.updatePromotionCode?.({ promotionCodeId: 'p1' })).rejects.toThrow(/active or metadata/u);
    for (const badId of [' ', 'promo/1', 'promo?x=1', 'promo#frag', 'promo..1']) {
      await expect(provider.updatePromotionCode?.({ promotionCodeId: badId, active: false })).rejects.toThrow(/promotionCodeId/u);
    }
    await expect(provider.listPromotionCodes?.({ limit: 0 })).rejects.toThrow(/between 1 and 100/u);
    await expect(provider.listPromotionCodes?.({ limit: 101 })).rejects.toThrow(/between 1 and 100/u);

    // Fail closed when Stripe returns test-mode object in live mode.
    await expect(provider.createCoupon?.({ duration: 'once', percentOff: 10 })).rejects.toThrow(/coupon livemode/u);
    await expect(provider.listPromotionCodes?.()).rejects.toThrow(/promotion code livemode/u);

    // Sandbox fails closed when Stripe returns live-mode object.
    const sandboxProvider = makeStripe(true, async () =>
      Response.json({ id: 'c_live', duration: 'once', valid: true, livemode: true, metadata: {} }),
    );
    await expect(sandboxProvider.createCoupon?.({ duration: 'once', percentOff: 10 })).rejects.toThrow(/coupon livemode/u);
  });

  it('supports runtime promotionCodeId and allowPromotionCodes in live and sandbox startCheckout and rejects conflicting options before HTTP', async () => {
    for (const sandbox of [false, true]) {
      const seenBodies: URLSearchParams[] = [];
      const provider = makeStripe(sandbox, async (request) => {
        const url = new URL(request.url);
        if (request.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
          seenBodies.push(new URLSearchParams(await request.text()));
          return Response.json({
            id: sandbox ? 'cs_test_rt' : 'cs_live_rt',
            url: 'https://checkout.stripe.test/session',
            customer: 'cus_rt',
            livemode: !sandbox,
            ...(sandbox ? { managed_payments: { enabled: true } } : {}),
          });
        }
        throw new Error(`Unexpected Stripe request: ${request.method} ${url.pathname}`);
      });

      // Conflicting combinations and malformed promotionCodeId fail closed before any HTTP call.
      await expect(provider.startCheckout({
        principalScope: 'workspace:rt',
        plan: 'price_base',
        promotion: liveCheckoutOffer(),
        promotionCodeId: 'promo_live_123',
        returnTo: 'https://app.example.test/billing',
        idempotencyKey: 'bad-1',
      })).rejects.toThrow(/cannot combine/u);
      await expect(provider.startCheckout({
        principalScope: 'workspace:rt',
        plan: 'price_base',
        promotion: liveCheckoutOffer(),
        allowPromotionCodes: true,
        returnTo: 'https://app.example.test/billing',
        idempotencyKey: 'bad-2',
      })).rejects.toThrow(/cannot combine/u);
      await expect(provider.startCheckout({
        principalScope: 'workspace:rt',
        plan: 'price_base',
        promotionCodeId: 'promo_live_123',
        allowPromotionCodes: true,
        returnTo: 'https://app.example.test/billing',
        idempotencyKey: 'bad-3',
      })).rejects.toThrow(/cannot combine/u);
      await expect(provider.startCheckout({
        principalScope: 'workspace:rt',
        plan: 'price_base',
        promotionCodeId: 'promo/bad',
        returnTo: 'https://app.example.test/billing',
        idempotencyKey: 'bad-4',
      })).rejects.toThrow(/promotionCodeId/u);
      expect(seenBodies).toHaveLength(0);

      // Runtime promotionCodeId applies discounts[0][promotion_code] without allow_promotion_codes.
      await provider.startCheckout({
        principalScope: 'workspace:rt',
        plan: 'price_base',
        promotionCodeId: 'promo_live_123',
        returnTo: 'https://app.example.test/billing',
        idempotencyKey: 'rt-code',
      });
      expect(seenBodies[0]?.get('discounts[0][promotion_code]')).toBe('promo_live_123');
      expect(seenBodies[0]?.get('allow_promotion_codes')).toBeNull();

      // allowPromotionCodes enables Stripe Checkout promotion entry without discounts.
      await provider.startCheckout({
        principalScope: 'workspace:rt',
        plan: 'price_base',
        allowPromotionCodes: true,
        returnTo: 'https://app.example.test/billing',
        idempotencyKey: 'rt-allow',
      });
      expect(seenBodies[1]?.get('allow_promotion_codes')).toBe('true');
      expect(seenBodies[1]?.get('discounts[0][promotion_code]')).toBeNull();
    }
  });

  it('preserves trial_period_days when combined with promotionCodeId or allowPromotionCodes', async () => {
    const trialOffer: BillingCheckoutPromotion = {
      catalog: 'notes_v1',
      planId: 'pro',
      name: 'Two Week Trial',
      interval: 'month',
      currency: 'usd',
      window: {
        startsAt: '2026-05-01T00:00:00.000Z',
        endsAt: '2027-01-01T00:00:00.000Z',
      },
      eligibility: 'new-subscribers',
      benefit: { kind: 'trial', days: 14 },
    };
    const seenBodies: URLSearchParams[] = [];
    const provider = makeStripe(false, async (request) => {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/v1/subscriptions') {
        return Response.json({ data: [] });
      }
      if (request.method === 'GET' && url.pathname === '/v1/prices') {
        return Response.json({
          data: [{
            id: 'price_live_trial',
            product: 'archimancy_notes_v1_pro_base',
            currency: 'usd',
            unit_amount: 2000,
            recurring: { interval: 'month', interval_count: 1 },
            active: true,
            livemode: true,
            metadata: {
              archimancy_catalog: 'notes_v1',
              archimancy_plan_id: 'pro',
              archimancy_price_component: 'base',
            },
          }],
        });
      }
      if (request.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
        seenBodies.push(new URLSearchParams(await request.text()));
        return Response.json({
          id: 'cs_live_trial',
          url: 'https://checkout.stripe.test/trial',
          customer: 'cus_trial',
          livemode: true,
        });
      }
      throw new Error(`Unexpected Stripe request: ${request.method} ${url.pathname}`);
    });

    await provider.startCheckout({
      principalScope: 'workspace:trial',
      plan: 'pro',
      items: [{ price: 'pro_month_base', quantity: 1 }],
      promotion: trialOffer,
      promotionCodeId: 'promo_trial_123',
      returnTo: 'https://app.example.test/billing',
      idempotencyKey: 'trial-code',
    });
    expect(seenBodies[0]?.get('subscription_data[trial_period_days]')).toBe('14');
    expect(seenBodies[0]?.get('discounts[0][promotion_code]')).toBe('promo_trial_123');
    expect(seenBodies[0]?.get('allow_promotion_codes')).toBeNull();

    await provider.startCheckout({
      principalScope: 'workspace:trial',
      plan: 'pro',
      items: [{ price: 'pro_month_base', quantity: 1 }],
      promotion: trialOffer,
      allowPromotionCodes: true,
      returnTo: 'https://app.example.test/billing',
      idempotencyKey: 'trial-allow',
    });
    expect(seenBodies[1]?.get('subscription_data[trial_period_days]')).toBe('14');
    expect(seenBodies[1]?.get('allow_promotion_codes')).toBe('true');
    expect(seenBodies[1]?.get('discounts[0][promotion_code]')).toBeNull();
  });
});
