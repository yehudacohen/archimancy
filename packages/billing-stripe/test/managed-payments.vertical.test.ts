import { randomBytes } from 'node:crypto';
import {
  billingPlanCheckoutItems,
  billingPlanCheckoutPromotion,
  type BillingPlanInterval,
  type BillingPlanPromotion,
  type BillingPostgresClient,
  createBillingExactCoordinator,
  createBillingPostgresExactStore,
  defineBillingPlanCatalog,
  effectiveBillingPlan,
} from '@archimancy/billing';
import { PGlite } from '@electric-sql/pglite';
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { StripePayments } from '../src/index.js';

function credentials() {
  const fixture = randomBytes(20).toString('hex');
  return { environment: 'test', apiKey: `sk_test_${fixture}`, publishableKey: `pk_test_${fixture}`, webhookSecret: `whsec_${fixture}` };
}

const planCatalog = defineBillingPlanCatalog({
  version: 1, namespace: 'example', defaultPlanId: 'free',
  plans: [
    { id: 'free', name: 'Free', subject: 'organization', limits: {}, features: {}, price: null },
    { id: 'team', name: 'Team', subject: 'organization', limits: {}, features: {}, statementDescriptor: 'Example Team',
      price: { taxCode: 'txcd_10103001', currency: 'usd', base: { month: 1000, year: 10_000 },
        extraSeat: { month: 100, year: 1000 }, includedSeats: 1 } },
  ],
});
const offerWindow = { startsAt: '2027-02-20T00:00:00.000Z', endsAt: '2027-03-01T00:00:00.000Z' };
const offerCases = [
  { interval: 'month', benefit: { kind: 'percent', percentOff: 50, duration: { kind: 'periods', periods: 3 } },
    duration: 'repeating', months: 3 },
  { interval: 'year', benefit: { kind: 'fixed', amountOff: 500, duration: { kind: 'periods', periods: 2 } },
    duration: 'repeating', months: 24 },
  { interval: 'year', benefit: { kind: 'percent', percentOff: 20, duration: { kind: 'once' } },
    duration: 'once', months: null },
  { interval: 'month', benefit: { kind: 'fixed', amountOff: 250, duration: { kind: 'forever' } },
    duration: 'forever', months: null },
  { interval: 'month', benefit: { kind: 'trial', days: 30 }, duration: null, months: null },
] as const satisfies readonly {
  interval: BillingPlanInterval; benefit: BillingPlanPromotion['benefit']; duration: string | null; months: number | null;
}[];

describe('Stripe Managed Payments sandbox', () => {
  it.each(['sk', 'rk'])('refuses a %s live-shaped credential at construction in every mode', prefix => {
    const fixture = credentials();
    const apiKey = fixture.apiKey.replace(/^sk_test_/u, `${prefix}_live_`);
    for (const environment of ['test', 'live', '']) {
      expect(() => StripePayments.fromSandbox({ ...fixture, apiKey, environment })).toThrow('sandbox credentials');
    }
  });

  it('requires test mode and sandbox public credentials before constructing the transport', () => {
    const fixture = credentials();
    expect(() => StripePayments.fromSandbox({ ...fixture, environment: 'live' })).toThrow('sandbox credentials');
    expect(() => StripePayments.fromSandbox({
      ...fixture, publishableKey: fixture.publishableKey.replace('pk_test_', 'pk_live_'),
    })).toThrow('sandbox credentials');
  });

  it.each(offerCases)('syncs a $benefit.kind offer for $interval plans and uses it in Checkout', async ({
    interval, benefit, duration, months,
  }) => {
    const fixture = credentials();
    const catalog = defineBillingPlanCatalog({
      ...planCatalog,
      plans: planCatalog.plans.map(plan => plan.price ? { ...plan, promotion: {
        name: 'Introductory offer', intervals: [interval], benefit, window: offerWindow, eligibility: 'new-subscribers',
      } } : plan),
    });
    const products = new Map<string, object>();
    const prices = new Map<string, object>();
    const coupons = new Map<string, object>();
    const promotions = new Map<string, { restrictions: { first_time_transaction: boolean } }>();
    let writes = 0;
    let now = new Date('2027-02-19T00:00:00.000Z');
    let expectOffer = false;
    let customerHasSubscription = false;
    const offer = billingPlanCheckoutPromotion(catalog, 'team', interval, new Date(offerWindow.startsAt));
    if (!offer) throw new Error('Expected a scheduled promotion.');
    const provider = StripePayments.fromSandbox(fixture, {
      clock: () => now,
      async fetch(input, init) {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const get = (key: string) => url.searchParams.get(key) ?? '';
        const read = (value: object | undefined) => Response.json({ data: value ? [value] : [] });
        expect(request.headers.get('stripe-version')).toBe('2026-11-18.endive');
        if (request.method === 'GET') {
          if (url.pathname === '/v1/products') return read(products.get(get('ids[]')));
          if (url.pathname === '/v1/prices') return read(prices.get(get('lookup_keys[]')));
          if (url.pathname.startsWith('/v1/coupons/')) {
            const coupon = coupons.get(url.pathname.split('/').at(-1) ?? '');
            return coupon ? Response.json(coupon) : new Response(null, { status: 404 });
          }
          if (url.pathname === '/v1/promotion_codes') return read(promotions.get(get('code')));
          if (url.pathname === '/v1/subscriptions') {
            expect([get('customer'), get('status'), get('limit')]).toEqual(['cus_fixture', 'all', '1']);
            return read(customerHasSubscription ? { id: 'sub_cancelled', status: 'canceled' } : undefined);
          }
          throw new Error('Unexpected Stripe read.');
        }
        writes++;
        const body = new URLSearchParams(await request.text());
        const id = body.get('id') ?? decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
        const lookupKey = body.get('lookup_key') ?? '';
        const metadata = Object.fromEntries([...body].flatMap(([key, value]) =>
          key.startsWith('metadata[') ? [[key.slice(9, -1), value]] : []));
        if (url.pathname === '/v1/products' || url.pathname.startsWith('/v1/products/')) {
          const product = { id, name: body.get('name'), tax_code: body.get('tax_code'),
            statement_descriptor: body.get('statement_descriptor'), active: true, livemode: false, metadata };
          products.set(id, product);
          return Response.json(product);
        }
        if (url.pathname === '/v1/prices') {
          const price = { id: `price_${prices.size}`, product: body.get('product'), currency: body.get('currency'),
            unit_amount: Number(body.get('unit_amount')), recurring: { interval: body.get('recurring[interval]'), interval_count: 1 },
            active: true, livemode: false, metadata };
          prices.set(lookupKey, price);
          return Response.json(price);
        }
        if (url.pathname === '/v1/coupons') {
          expect(body.get('applies_to[products][0]')).toBe('archimancy_test_example_team_base');
          expect(body.get('duration')).toBe(duration);
          expect(body.get('duration_in_months')).toBe(months === null ? null : String(months));
          expect(body.get('percent_off')).toBe(benefit.kind === 'percent' ? String(benefit.percentOff) : null);
          expect(body.get('amount_off')).toBe(benefit.kind === 'fixed' ? String(benefit.amountOff) : null);
          expect(body.get('currency')).toBe(benefit.kind === 'fixed' ? 'usd' : null);
          const optionalNumber = (key: string) => body.has(key) ? Number(body.get(key)) : null;
          const coupon = { id, name: body.get('name'), duration: body.get('duration'), currency: body.get('currency'),
            duration_in_months: optionalNumber('duration_in_months'),
            percent_off: optionalNumber('percent_off'), amount_off: optionalNumber('amount_off'),
            redeem_by: Number(body.get('redeem_by')), applies_to: { products: [body.get('applies_to[products][0]')] },
            valid: true, livemode: false, metadata };
          coupons.set(id, coupon);
          return Response.json(coupon);
        }
        if (url.pathname === '/v1/promotion_codes') {
          const code = body.get('code') ?? '';
          expect(coupons.has(body.get('promotion[coupon]') ?? '')).toBe(true);
          expect(body.get('restrictions[first_time_transaction]')).toBe('true');
          const promotion = { id: 'promo_fixture', code, expires_at: Number(body.get('expires_at')),
            promotion: { type: body.get('promotion[type]'), coupon: body.get('promotion[coupon]') },
            restrictions: { first_time_transaction: true },
            active: true, livemode: false, metadata };
          promotions.set(code, promotion);
          return Response.json(promotion);
        }
        if (url.pathname === '/v1/checkout/sessions') {
          expect(body.get('managed_payments[enabled]')).toBe('true');
          expect(body.get('mode')).toBe('subscription');
          expect(body.get('subscription_data[metadata][plan]')).toBe('team');
          expect(body.get('line_items[0][quantity]')).toBe('1');
          expect(body.get('line_items[1][quantity]')).toBe('2');
          expect(body.get('discounts[0][promotion_code]')).toBe(expectOffer && benefit.kind !== 'trial' ? 'promo_fixture' : null);
          expect(body.get('subscription_data[trial_period_days]')).toBe(expectOffer && benefit.kind === 'trial' ? String(benefit.days) : null);
          return Response.json({ id: 'cs_fixture', url: 'https://checkout.stripe.com/fixture', managed_payments: { enabled: true }, livemode: false });
        }
        if (url.pathname === '/v1/billing_portal/sessions') {
          expect(body.get('customer')).toBe('cus_fixture');
          return Response.json({ url: 'https://billing.stripe.com/fixture', livemode: false });
        }
        throw new Error('Unexpected Stripe effect.');
      },
    });
    if (!provider.syncCatalog) throw new Error('The sandbox provider must expose catalog sync.');
    const planned = await provider.syncCatalog({ catalog, mode: 'plan' });
    expect(planned.map(action => action.operation)).toEqual(
      ['create-product', 'create-product', ...Array(4).fill('create-price'),
        ...(benefit.kind === 'trial' ? [] : ['create-coupon', 'create-promotion-code'])],
    );
    expect(planned.filter(action => action.operation === 'create-product').map(action => action.statementDescriptor))
      .toEqual(['EXAMPLE TEAM', 'EXAMPLE TEAM']);
    expect(writes).toBe(0);
    expect(await provider.syncCatalog({ catalog, mode: 'apply' })).toEqual(planned);
    expect(await provider.syncCatalog({ catalog, mode: 'apply' })).toEqual([]);
    expect(writes).toBe(planned.length);
    const renamed = defineBillingPlanCatalog({
      ...catalog,
      plans: catalog.plans.map(plan => plan.price ? { ...plan, statementDescriptor: 'Studio Team' } : plan),
    });
    const diff = await provider.syncCatalog({ catalog: renamed, mode: 'plan' });
    expect(diff.map(action => [action.operation, action.statementDescriptor]))
      .toEqual([['update-product', 'STUDIO TEAM'], ['update-product', 'STUDIO TEAM']]);
    expect(writes).toBe(planned.length);
    expect(await provider.syncCatalog({ catalog: renamed, mode: 'apply' })).toEqual(diff);
    expect(await provider.syncCatalog({ catalog: renamed, mode: 'apply' })).toEqual([]);
    expect(products.size).toBe(2);
    expect(prices.size).toBe(4);
    const items = billingPlanCheckoutItems(catalog, 'team', 'organization', interval, 3);
    const scope = { principalScope: 'organization:fixture', returnTo: 'https://example.test/billing' };
    const checkout = { ...scope, plan: 'team', items, promotion: offer };
    await provider.startCheckout({ ...checkout, idempotencyKey: 'early' });
    now = new Date(offerWindow.startsAt);
    expectOffer = true;
    expect(await provider.startCheckout({ ...checkout, idempotencyKey: 'first' })).toMatchObject({ mode: 'test', provider: 'stripe-test' });
    const otherItems = billingPlanCheckoutItems(catalog, 'team', 'organization', interval === 'year' ? 'month' : 'year', 3);
    await expect(provider.startCheckout({ ...checkout, items: otherItems, idempotencyKey: 'wrong-interval' }))
      .rejects.toThrow('differs from the promoted catalog price');
    if (benefit.kind !== 'trial') {
      for (const record of promotions.values()) record.restrictions.first_time_transaction = false;
      await expect(provider.startCheckout({ ...checkout, idempotencyKey: 'mismatched-code' }))
        .rejects.toThrow('The Stripe promotion code differs');
    }
    expectOffer = false;
    customerHasSubscription = true;
    await provider.startCheckout({ ...checkout, providerCustomerId: 'cus_fixture', idempotencyKey: 'returning' });
    now = new Date(offerWindow.endsAt);
    expect(billingPlanCheckoutPromotion(catalog, 'team', interval, now)).toBeUndefined();
    expect(await provider.syncCatalog({ catalog: renamed, mode: 'plan' })).toEqual([]);
    await provider.startCheckout({ ...checkout, idempotencyKey: 'expired' });
    expect(await provider.openPortal({ ...scope, providerCustomerId: 'cus_fixture', idempotencyKey: 'portal' }))
      .toMatchObject({ mode: 'test', provider: 'stripe-test' });
  });

  it('verifies SDK-signed bytes and projects a same-second lapse through the PostgreSQL subscription store', async () => {
    const fixture = credentials();
    const timestamp = 1_800_000_000;
    const stripe = new Stripe(fixture.apiKey);
    const event = { id: 'evt_fixture', type: 'customer.subscription.updated', created: timestamp, livemode: false,
      data: { object: { id: 'sub_fixture', customer: 'cus_fixture', status: 'active',
        livemode: false,
        metadata: { principalScope: 'organization:fixture', plan: 'older-plan' }, managed_payments: { enabled: true },
        items: { data: [{ quantity: 1, current_period_start: timestamp - 60, current_period_end: timestamp + 60,
          price: { livemode: false, metadata: { archimancy_catalog: 'example', archimancy_plan_id: 'team', archimancy_price_component: 'base' } } }] } } } };
    let reads = 0;
    const provider = StripePayments.fromSandbox(fixture, {
      clock: () => new Date(timestamp * 1_000),
      async fetch(input, init) {
        const request = new Request(input, init);
        expect(new URL(request.url).pathname).toBe('/v1/subscriptions/sub_fixture');
        expect(request.method).toBe('GET');
        reads++;
        return Response.json({ ...event.data.object, status: 'canceled' });
      },
    });
    function sign(payload: string) {
      return stripe.webhooks.generateTestHeaderString({ payload, secret: fixture.webhookSecret, timestamp });
    }
    function request(sent: string, signature: string) {
      return { body: new TextEncoder().encode(sent), headers: { 'stripe-signature': signature } };
    }
    if (!provider.verifyWebhook || !provider.refreshWebhookSubscription) throw new Error('The sandbox provider must verify and refresh webhooks.');
    const payload = JSON.stringify(event);
    const signature = sign(payload);
    const signed = await provider.verifyWebhook(request(payload, `${signature},v1=${'0'.repeat(64)}`));
    expect(signed).toMatchObject({
      id: 'evt_fixture', provider: 'stripe-test', catalog: 'example', plan: 'team', status: 'active',
    });
    await expect(provider.verifyWebhook(request(`${payload} `, signature))).rejects.toThrow('signature is invalid');
    const live = JSON.stringify({ ...event, livemode: true });
    await expect(provider.verifyWebhook(request(live, sign(live)))).rejects.toThrow('outside the sandbox');
    expect(reads).toBe(0);
    const refreshed = await provider.refreshWebhookSubscription(signed);
    expect(refreshed).toEqual({ ...signed, status: 'cancelled' });
    expect(reads).toBe(1);

    const database = new PGlite();
    try {
      await database.exec(`
        CREATE TABLE archimancy_subscriptions (
          id text PRIMARY KEY, principal_scope text NOT NULL, provider text NOT NULL,
          provider_customer_id text NOT NULL, provider_subscription_id text NOT NULL, plan_id text NOT NULL,
          generation text NOT NULL, migration_version text, revision text NOT NULL DEFAULT '1', status text NOT NULL,
          cancel_at_period_end boolean NOT NULL DEFAULT false, period_start timestamptz NOT NULL,
          period_end timestamptz NOT NULL, provider_occurred_at timestamptz NOT NULL
        );
      `);
      await database.query(`
        INSERT INTO archimancy_subscriptions (id, principal_scope, provider, provider_customer_id, provider_subscription_id,
          plan_id, generation, status, period_start, period_end, provider_occurred_at)
        VALUES ($1, $2, $3, $4, $1, $5, '1', 'active', $6, $7, $8)
      `, [signed.subscriptionId, signed.principalScope, signed.provider, signed.customerId, signed.plan,
        signed.periodStart, signed.periodEnd, signed.occurredAt]);
      const client: BillingPostgresClient = {
        query: (statement, parameters) => database.query(statement, parameters && [...parameters]),
        transaction: handler => database.transaction(transaction => handler({
          query: (statement, parameters) => transaction.query(statement, parameters && [...parameters]),
        })),
      };
      const store = createBillingPostgresExactStore(client);
      const coordinator = createBillingExactCoordinator({ store, payments: provider });
      await expect(coordinator.replaceFromProvider(refreshed, '1')).resolves.toBe('updated');
      const state = (await store.getSubscription(signed.subscriptionId))?.value;
      expect(state).toMatchObject({ status: 'cancelled', planId: 'team', principalScope: 'organization:fixture' });
      if (typeof state?.planId !== 'string' || typeof state.status !== 'string') throw new Error('Missing subscription projection.');
      expect(effectiveBillingPlan(planCatalog, 'organization', { planId: state.planId, status: state.status }).id).toBe('free');
    } finally {
      await database.close();
    }
  });

  it('exposes syncCatalog in live mode with live IDs and enforces fail-closed livemode matching in both live and sandbox modes', async () => {
    const liveCatalog = defineBillingPlanCatalog({
      ...planCatalog,
      plans: planCatalog.plans.map(plan => plan.price ? {
        ...plan,
        promotion: {
          name: 'Launch offer',
          intervals: ['month'],
          benefit: { kind: 'percent', percentOff: 25, duration: { kind: 'once' } },
          window: offerWindow,
          eligibility: 'new-subscribers',
        },
      } : plan),
    });

    const createSyncMock = (
      mode: 'live' | 'test',
      overrides: {
        readonly productGetLivemode?: boolean;
        readonly productPostLivemode?: boolean;
        readonly priceGetLivemode?: boolean;
        readonly pricePostLivemode?: boolean;
        readonly couponGetLivemode?: boolean;
      } = {},
    ) => {
      const livemode = mode === 'live';
      const products = new Map<string, object>();
      const prices = new Map<string, object>();
      const coupons = new Map<string, object>();
      const promotions = new Map<string, object>();
      const createdIds: string[] = [];
      const fetchMock: typeof fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const url = new URL(request.url);
          const get = (key: string) => url.searchParams.get(key) ?? '';
          const read = (value: object | undefined) => Response.json({ data: value ? [value] : [] });
          if (request.method === 'GET') {
            if (url.pathname === '/v1/products') return read(products.get(get('ids[]')));
            if (url.pathname === '/v1/prices') return read(prices.get(get('lookup_keys[]')));
            if (url.pathname.startsWith('/v1/coupons/')) {
              const coupon = coupons.get(url.pathname.split('/').at(-1) ?? '');
              return coupon ? Response.json(coupon) : new Response(null, { status: 404 });
            }
            if (url.pathname === '/v1/promotion_codes') return read(promotions.get(get('code')));
            throw new Error(`Unexpected GET ${url.pathname}`);
          }
          const body = new URLSearchParams(await request.text());
          const id = body.get('id') ?? decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
          const lookupKey = body.get('lookup_key') ?? '';
          const metadata = Object.fromEntries([...body].flatMap(([key, value]) =>
            key.startsWith('metadata[') ? [[key.slice(9, -1), value]] : []));
          if (url.pathname === '/v1/products' || url.pathname.startsWith('/v1/products/')) {
            createdIds.push(id);
            const product = {
              id, name: body.get('name'), tax_code: body.get('tax_code'),
              statement_descriptor: body.get('statement_descriptor'), active: true,
              livemode: overrides.productPostLivemode ?? livemode, metadata,
            };
            products.set(id, { ...product, livemode: overrides.productGetLivemode ?? product.livemode });
            return Response.json(product);
          }
          if (url.pathname === '/v1/prices') {
            const price = {
              id: `price_${prices.size}`, product: body.get('product'), currency: body.get('currency'),
              unit_amount: Number(body.get('unit_amount')),
              recurring: { interval: body.get('recurring[interval]'), interval_count: 1 },
              active: true, livemode: overrides.pricePostLivemode ?? livemode, metadata,
            };
            prices.set(lookupKey, { ...price, livemode: overrides.priceGetLivemode ?? price.livemode });
            return Response.json(price);
          }
          if (url.pathname === '/v1/coupons') {
            createdIds.push(id);
            const coupon = {
              id, name: body.get('name'), duration: body.get('duration'), currency: body.get('currency'),
              duration_in_months: body.has('duration_in_months') ? Number(body.get('duration_in_months')) : null,
              percent_off: body.has('percent_off') ? Number(body.get('percent_off')) : null,
              amount_off: body.has('amount_off') ? Number(body.get('amount_off')) : null,
              redeem_by: Number(body.get('redeem_by')),
              applies_to: { products: [body.get('applies_to[products][0]')] },
              valid: true, livemode, metadata,
            };
            coupons.set(id, { ...coupon, livemode: overrides.couponGetLivemode ?? livemode });
            return Response.json(coupon);
          }
          if (url.pathname === '/v1/promotion_codes') {
            const code = body.get('code') ?? '';
            const promotion = {
              id: `promo_${promotions.size}`, code, expires_at: Number(body.get('expires_at')),
              promotion: { type: body.get('promotion[type]'), coupon: body.get('promotion[coupon]') },
              restrictions: { first_time_transaction: true },
              active: true, livemode, metadata,
            };
            promotions.set(code, promotion);
            return Response.json(promotion);
          }
          throw new Error(`Unexpected POST ${url.pathname}`);
        },
        { preconnect: () => undefined },
      );
      return { fetch: fetchMock, products, prices, coupons, createdIds };
    };

    const makeLiveProvider = (fetchImpl: typeof fetch) => StripePayments.fromSecret({
      secrets: { apiKey: { name: 'live', key: 'apiKey' }, webhookSecret: { name: 'live', key: 'webhookSecret' } },
      resolveSecret: async ref => ref.key === 'apiKey' ? `sk_live_${randomBytes(16).toString('hex')}` : `whsec_${randomBytes(16).toString('hex')}`,
      fetch: fetchImpl,
      clock: () => new Date('2027-02-19T00:00:00.000Z'),
    });

    // Live mode exposes syncCatalog, creates live product/coupon IDs without _test_, and stays idempotent.
    const liveMock = createSyncMock('live');
    const liveProvider = makeLiveProvider(liveMock.fetch);
    expect(liveProvider.mode).toBe('live');
    if (!liveProvider.syncCatalog) throw new Error('The live provider must expose catalog sync.');
    const planned = await liveProvider.syncCatalog({ catalog: liveCatalog, mode: 'plan' });
    expect(planned.map(action => action.operation)).toEqual([
      'create-product', 'create-product', 'create-price', 'create-price', 'create-price', 'create-price',
      'create-coupon', 'create-promotion-code',
    ]);
    await expect(liveProvider.syncCatalog({ catalog: liveCatalog, mode: 'apply' })).resolves.toEqual(planned);
    expect(liveMock.createdIds).toContain('archimancy_example_team_base');
    expect(liveMock.createdIds).toContain('archimancy_example_team_seat');
    expect(liveMock.createdIds.some(id => id.startsWith('archimancy_launch_'))).toBe(true);
    expect(liveMock.createdIds.some(id => id.includes('_test_'))).toBe(false);
    await expect(liveProvider.syncCatalog({ catalog: liveCatalog, mode: 'apply' })).resolves.toEqual([]);

    // Live mode fails closed when Stripe returns test-mode (livemode: false) objects.
    const liveBadProductGet = createSyncMock('live', { productGetLivemode: false });
    const liveBadProductGetProvider = makeLiveProvider(liveBadProductGet.fetch);
    await liveBadProductGetProvider.syncCatalog?.({ catalog: liveCatalog, mode: 'apply' });
    await expect(liveBadProductGetProvider.syncCatalog?.({ catalog: liveCatalog, mode: 'plan' }))
      .rejects.toThrow(/product livemode \(false\) does not match expected live mode/u);

    const liveBadProductPost = createSyncMock('live', { productPostLivemode: false });
    await expect(makeLiveProvider(liveBadProductPost.fetch).syncCatalog?.({ catalog: liveCatalog, mode: 'apply' }))
      .rejects.toThrow(/product livemode \(false\) does not match expected live mode/u);

    const liveBadPriceGet = createSyncMock('live', { priceGetLivemode: false });
    const liveBadPriceGetProvider = makeLiveProvider(liveBadPriceGet.fetch);
    await liveBadPriceGetProvider.syncCatalog?.({ catalog: liveCatalog, mode: 'apply' });
    await expect(liveBadPriceGetProvider.syncCatalog?.({ catalog: liveCatalog, mode: 'plan' }))
      .rejects.toThrow(/price livemode \(false\) does not match expected live mode/u);

    const liveBadPricePost = createSyncMock('live', { pricePostLivemode: false });
    await expect(makeLiveProvider(liveBadPricePost.fetch).syncCatalog?.({ catalog: liveCatalog, mode: 'apply' }))
      .rejects.toThrow(/price livemode \(false\) does not match expected live mode/u);

    const liveBadCouponGet = createSyncMock('live', { couponGetLivemode: false });
    const liveBadCouponGetProvider = makeLiveProvider(liveBadCouponGet.fetch);
    await liveBadCouponGetProvider.syncCatalog?.({ catalog: liveCatalog, mode: 'apply' });
    await expect(liveBadCouponGetProvider.syncCatalog?.({ catalog: liveCatalog, mode: 'plan' }))
      .rejects.toThrow(/coupon livemode \(false\) does not match expected live mode/u);

    // Sandbox mode fails closed when Stripe returns live-mode (livemode: true) objects.
    const makeSandboxProvider = (fetchImpl: typeof fetch) => StripePayments.fromSandbox(credentials(), {
      fetch: fetchImpl,
      clock: () => new Date('2027-02-19T00:00:00.000Z'),
    });
    const sandboxBadProductGet = createSyncMock('test', { productGetLivemode: true });
    const sandboxBadProductGetProvider = makeSandboxProvider(sandboxBadProductGet.fetch);
    await sandboxBadProductGetProvider.syncCatalog?.({ catalog: liveCatalog, mode: 'apply' });
    await expect(sandboxBadProductGetProvider.syncCatalog?.({ catalog: liveCatalog, mode: 'plan' }))
      .rejects.toThrow(/product livemode \(true\) does not match expected test mode/u);

    const sandboxBadPricePost = createSyncMock('test', { pricePostLivemode: true });
    await expect(makeSandboxProvider(sandboxBadPricePost.fetch).syncCatalog?.({ catalog: liveCatalog, mode: 'apply' }))
      .rejects.toThrow(/price livemode \(true\) does not match expected test mode/u);
  });
});
