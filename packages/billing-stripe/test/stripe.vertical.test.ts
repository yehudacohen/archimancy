import { createHmac } from 'node:crypto';
import {
  StripePayments,
  StripeWebhookAuthenticationError,
  StripeWebhookPayloadError,
  StripeWebhookUnsupportedEventError,
} from '@archimancy/billing-stripe';
import { describe, expect, it } from 'vitest';

describe('Stripe payment adapter', () => {
  it('authenticates raw webhook bytes and derives provider-neutral events', async () => {
    const body = new TextEncoder().encode(JSON.stringify({
      id: 'evt_1',
      type: 'customer.subscription.updated',
      created: 1_767_225_600,
      livemode: true,
      data: {
        object: {
          id: 'sub_1',
          customer: 'cus_1',
          status: 'active',
          livemode: true,
          current_period_start: 1_767_225_600,
          current_period_end: 1_769_904_000,
          metadata: {
            principalScope: 'workspace:one',
            plan: 'price_pro',
          },
        },
      },
    }));
    const timestamp = 1_767_225_600;
    const signature = createHmac('sha256', 'webhook-secret')
      .update(`${timestamp}.${new TextDecoder().decode(body)}`)
      .digest('hex');
    const provider = StripePayments.fromSecret({
      secrets: {
        apiKey: { name: 'stripe', key: 'apiKey' },
        webhookSecret: { name: 'stripe', key: 'webhookSecret' },
      },
      async resolveSecret(reference) {
        return reference.key === 'apiKey' ? 'sk_test' : 'webhook-secret';
      },
      clock: () => new Date(timestamp * 1000),
    });
    await expect(provider.verifyWebhook?.({
      body,
      headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` },
    })).resolves.toMatchObject({
      provider: 'stripe',
      id: 'evt_1',
      principalScope: 'workspace:one',
      plan: 'price_pro',
      status: 'active',
    });
    await expect(provider.verifyWebhook?.({
      body,
      headers: { 'stripe-signature': `t=${timestamp},v1=${'0'.repeat(64)}` },
    })).rejects.toThrow('signature is invalid');
    await expect(provider.verifyWebhook?.({
      body: new TextEncoder().encode(
        new TextDecoder().decode(body).replace('workspace:one', 'workspace:two'),
      ),
      headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` },
    })).rejects.toThrow('signature is invalid');
    const staleTimestamp = timestamp - 301;
    const staleSignature = createHmac('sha256', 'webhook-secret')
      .update(`${staleTimestamp}.${new TextDecoder().decode(body)}`)
      .digest('hex');
    await expect(provider.verifyWebhook?.({
      body,
      headers: {
        'stripe-signature': `t=${staleTimestamp},v1=${staleSignature}`,
      },
    })).rejects.toThrow('outside the accepted timestamp window');
  });

  it('passes idempotency and secret-derived credentials only on the server request', async () => {
    let requestInit: RequestInit | undefined;
    const request: typeof fetch = Object.assign(
      async (
        _input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        requestInit = init;
        return new Response(JSON.stringify({
            id: 'cs_1',
            url: 'https://checkout.stripe.test/cs_1',
            customer: null,
          }), { status: 200 });
      },
      {
        preconnect(_url: string | URL) {
          // Test transport has no socket pool to warm.
        },
      },
    );
    const provider = StripePayments.fromSecret({
      endpoint: 'https://api.stripe.test/v1',
      secrets: {
        apiKey: { name: 'stripe', key: 'apiKey' },
        webhookSecret: { name: 'stripe', key: 'webhookSecret' },
      },
      async resolveSecret() {
        return 'server-secret';
      },
      fetch: request,
    });
    const checkout = await provider.startCheckout({
      principalScope: 'workspace:one',
      plan: 'price_pro',
      returnTo: 'https://app.example.test/billing',
      idempotencyKey: 'checkout-1',
    });
    expect(checkout.providerCustomerId).toBeUndefined();
    expect(requestInit?.headers).toMatchObject({
      authorization: 'Bearer server-secret',
      'idempotency-key': 'checkout-1',
    });
    expect(String(requestInit?.body)).toContain(
      'subscription_data%5Bmetadata%5D%5BprincipalScope%5D=workspace%3Aone',
    );
  });

  it('resolves logical catalog prices and reports metered usage without changing application contracts', async () => {
    const requests: string[] = [];
    const bodies = new Map<string, string>();
    const request: typeof fetch = Object.assign(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        const url = String(input);
        requests.push(`${init?.method ?? 'GET'} ${url}`);
        if (init?.body) bodies.set(url, String(init.body));
        if (url.includes('/prices?')) {
          return Response.json({ data: [{ id: 'price_resolved' }] });
        }
        if (url.endsWith('/checkout/sessions')) {
          expect(String(init?.body)).toContain('price_resolved');
          return Response.json({
            id: 'cs_2',
            url: 'https://checkout.stripe.test/cs_2',
            customer: 'cus_2',
          });
        }
        if (url.endsWith('/billing/meter_events')) {
          return Response.json({
            identifier: 'usage-1',
            created: 1_767_225_600,
          });
        }
        if (url.endsWith('/billing_portal/sessions')) {
          return Response.json({
            id: 'bps_1',
            url: 'https://billing.stripe.test/session',
          });
        }
        if (url.endsWith('/subscriptions/sub_2')) {
          return Response.json({
            id: 'sub_2',
            current_period_end: 1_769_904_000,
          });
        }
        return new Response(null, { status: 404 });
      },
      {
        preconnect(_url: string | URL) {
          // Test transport has no socket pool to warm.
        },
      },
    );
    const provider = StripePayments.fromSecret({
      endpoint: 'https://api.stripe.test/v1',
      secrets: {
        apiKey: { name: 'stripe', key: 'apiKey' },
        webhookSecret: { name: 'stripe', key: 'webhookSecret' },
      },
      async resolveSecret() {
        return 'server-secret';
      },
      fetch: request,
    });
    await provider.startCheckout({
      principalScope: 'workspace:one',
      plan: 'team_monthly',
      returnTo: 'https://app.example.test/billing',
      idempotencyKey: 'checkout-2',
    });
    await provider.openPortal({
      principalScope: 'workspace:one',
      providerCustomerId: 'cus_2',
      returnTo: 'https://app.example.test/billing',
      idempotencyKey: 'portal-2',
    });
    await provider.changeSubscription?.({
      principalScope: 'workspace:one',
      providerSubscriptionId: 'sub_2',
      items: [{ price: 'team_monthly' }],
      timing: 'immediate',
      idempotencyKey: 'change-2',
    });
    await expect(provider.reportUsage?.({
      principalScope: 'workspace:one',
      providerCustomerId: 'cus_2',
      meter: 'ai_tokens',
      quantity: 125,
      occurredAt: '2026-01-01T00:00:00.000Z',
      idempotencyKey: 'usage-1',
    })).resolves.toMatchObject({
      provider: 'stripe',
      providerEventId: 'usage-1',
    });
    expect(requests).toEqual([
      'GET https://api.stripe.test/v1/prices?lookup_keys%5B%5D=team_monthly&active=true&limit=1',
      'POST https://api.stripe.test/v1/checkout/sessions',
      'POST https://api.stripe.test/v1/billing_portal/sessions',
      'GET https://api.stripe.test/v1/prices?lookup_keys%5B%5D=team_monthly&active=true&limit=1',
      'POST https://api.stripe.test/v1/subscriptions/sub_2',
      'POST https://api.stripe.test/v1/billing/meter_events',
    ]);
    expect(
      bodies.get('https://api.stripe.test/v1/billing_portal/sessions'),
    ).toContain('customer=cus_2');
    expect(
      bodies.get('https://api.stripe.test/v1/subscriptions/sub_2'),
    ).toContain('items%5B0%5D%5Bprice%5D=price_resolved');
    expect(
      bodies.get('https://api.stripe.test/v1/billing/meter_events'),
    ).toContain('payload%5Bstripe_customer_id%5D=cus_2');
  });

  it('reports pre-I/O failure, entered lost acknowledgement, and exact provider observation truthfully', async () => {
    const calls: string[] = [];
    const request: typeof fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.includes('/prices?')) return Response.json({ data: [{ id: 'price_pro' }] });
      if ((init?.method ?? 'GET') === 'GET') {
        return Response.json({ id: 'sub_exact', status: 'active', metadata: { archimancyChangeId: 'effect-change', archimancyCancellationId: 'effect-cancel' } });
      }
      if (String(init?.headers && Reflect.get(init.headers, 'idempotency-key')) === 'effect-cancel:marker') {
        return Response.json({ id: 'sub_exact', metadata: { archimancyCancellationId: 'effect-cancel' } });
      }
      throw new Error('acknowledgement lost');
    }, { preconnect() {} });
    const provider = StripePayments.fromSecret({
      endpoint: 'https://api.stripe.test/v1',
      secrets: { apiKey: { name: 'stripe', key: 'apiKey' }, webhookSecret: { name: 'stripe', key: 'webhookSecret' } },
      async resolveSecret() { return 'server-secret'; },
      fetch: request,
    });
    await expect(provider.dispatchSubscriptionChange?.({ principalScope: 'workspace:one', providerSubscriptionId: 'sub_exact', items: [{ price: 'pro' }], timing: 'immediate', idempotencyKey: 'effect-change' }))
      .resolves.toEqual({ providerCallEntered: true, outcome: 'unknown', error: 'acknowledgement lost' });
    await expect(provider.observeSubscriptionChange?.({ principalScope: 'workspace:one', providerSubscriptionId: 'sub_exact', items: [{ price: 'pro' }], timing: 'immediate', idempotencyKey: 'effect-change' }))
      .resolves.toMatchObject({ state: 'applied', providerReference: 'sub_exact' });
    await expect(provider.dispatchSubscriptionCancellation?.({ principalScope: 'workspace:one', providerSubscriptionId: 'sub_exact', timing: 'immediate', idempotencyKey: 'effect-cancel' }))
      .resolves.toEqual({ providerCallEntered: true, outcome: 'unknown', error: 'acknowledgement lost' });
    await expect(provider.observeSubscriptionCancellation?.({ principalScope: 'workspace:one', providerSubscriptionId: 'sub_exact', timing: 'immediate', idempotencyKey: 'effect-cancel' }))
      .resolves.toEqual({ state: 'unknown' });
    expect(calls.filter(call => call.includes('/subscriptions/sub_exact'))).toHaveLength(5);

    let preIoCalls = 0;
    const preIo = StripePayments.fromSecret({
      secrets: { apiKey: { name: 'stripe' }, webhookSecret: { name: 'stripe' } },
      async resolveSecret() { throw new Error('secret unavailable'); },
      fetch: Object.assign(async () => { preIoCalls += 1; return Response.json({}); }, { preconnect() {} }),
    });
    await expect(preIo.dispatchSubscriptionCancellation?.({ principalScope: 'workspace:one', providerSubscriptionId: 'sub_exact', timing: 'immediate', idempotencyKey: 'effect-cancel' }))
      .resolves.toEqual({ providerCallEntered: false, error: 'secret unavailable' });
    expect(preIoCalls).toBe(0);
  });

  it('keeps authentication, unsupported events, and malformed payloads distinct', async () => {
    const timestamp = 1_767_225_600;
    const provider = StripePayments.fromSecret({
      secrets: {
        apiKey: { name: 'stripe', key: 'apiKey' },
        webhookSecret: { name: 'stripe', key: 'webhookSecret' },
      },
      async resolveSecret() {
        return 'webhook-secret';
      },
      clock: () => new Date(timestamp * 1000),
    });
    const signed = (value: string) => {
      const body = new TextEncoder().encode(value);
      const signature = createHmac('sha256', 'webhook-secret')
        .update(`${timestamp}.${value}`)
        .digest('hex');
      return {
        body,
        headers: {
          'stripe-signature': `t=${timestamp},v1=${signature}`,
        },
      };
    };

    await expect(provider.verifyWebhook?.({
      body: new Uint8Array(),
      headers: {},
    })).rejects.toBeInstanceOf(StripeWebhookAuthenticationError);
    await expect(
      provider.verifyWebhook?.(signed('{')),
    ).rejects.toBeInstanceOf(StripeWebhookPayloadError);
    await expect(
      provider.verifyWebhook?.(signed(JSON.stringify({
        id: 'evt_invoice',
        type: 'invoice.created',
        created: timestamp,
        livemode: true,
      }))),
    ).rejects.toBeInstanceOf(StripeWebhookUnsupportedEventError);
  });

  it('fails closed with actionable URL diagnostics before making a request', async () => {
    const unreachable: typeof fetch = Object.assign(
      async () => {
        throw new Error('request should not be reached');
      },
      {
        preconnect(_url: string | URL) {
          // Validation fails before transport selection.
        },
      },
    );
    const provider = (endpoint: string) => StripePayments.fromSecret({
      endpoint,
      secrets: {
        apiKey: { name: 'stripe', key: 'apiKey' },
        webhookSecret: { name: 'stripe', key: 'webhookSecret' },
      },
      async resolveSecret() {
        return 'server-secret';
      },
      fetch: unreachable,
    });

    await expect(provider('not-an-absolute-url').startCheckout({
      principalScope: 'workspace:one',
      plan: 'price_pro',
      returnTo: 'https://app.example.test/billing',
      idempotencyKey: 'invalid-endpoint',
    })).rejects.toThrow(
      'Stripe API endpoint must be an absolute HTTP(S) URL.',
    );
    await expect(provider('https://api.stripe.test/v1').startCheckout({
      principalScope: 'workspace:one',
      plan: 'price_pro',
      returnTo: '/billing',
      idempotencyKey: 'invalid-return',
    })).rejects.toThrow(
      'Billing return URL must be an absolute HTTP(S) URL.',
    );
  });

  it('parses modern items.data[0] and legacy top-level periods, cancelAtPeriodEnd, and paused/resumed events in live mode', async () => {
    const timestamp = 1_767_225_600;
    const periodStart = 1_767_225_600;
    const periodEnd = 1_769_904_000;
    const provider = StripePayments.fromSecret({
      secrets: {
        apiKey: { name: 'stripe', key: 'apiKey' },
        webhookSecret: { name: 'stripe', key: 'webhookSecret' },
      },
      async resolveSecret() {
        return 'webhook-secret';
      },
      clock: () => new Date(timestamp * 1000),
    });
    const signPayload = (payload: object) => {
      const text = JSON.stringify(payload);
      const signature = createHmac('sha256', 'webhook-secret')
        .update(`${timestamp}.${text}`)
        .digest('hex');
      return {
        body: new TextEncoder().encode(text),
        headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` },
      };
    };

    // Modern Stripe API (>= 2025-03-31.basil) places periods on items.data[0] with no top-level fields.
    const cases: readonly {
      readonly type: string;
      readonly stripeStatus: string;
      readonly expectedStatus: string;
      readonly cancelAtPeriodEnd: boolean;
    }[] = [
      { type: 'customer.subscription.created', stripeStatus: 'active', expectedStatus: 'active', cancelAtPeriodEnd: false },
      { type: 'customer.subscription.updated', stripeStatus: 'active', expectedStatus: 'active', cancelAtPeriodEnd: true },
      { type: 'customer.subscription.deleted', stripeStatus: 'canceled', expectedStatus: 'cancelled', cancelAtPeriodEnd: false },
      { type: 'customer.subscription.paused', stripeStatus: 'paused', expectedStatus: 'cancelled', cancelAtPeriodEnd: false },
      { type: 'customer.subscription.resumed', stripeStatus: 'active', expectedStatus: 'active', cancelAtPeriodEnd: false },
    ];
    for (const testCase of cases) {
      const event = await provider.verifyWebhook?.(signPayload({
        id: `evt_modern_${testCase.type}`,
        type: testCase.type,
        created: timestamp,
        livemode: true,
        data: {
          object: {
            id: 'sub_live_modern',
            customer: 'cus_live',
            status: testCase.stripeStatus,
            livemode: true,
            cancel_at_period_end: testCase.cancelAtPeriodEnd,
            items: {
              data: [{
                quantity: 1,
                current_period_start: periodStart,
                current_period_end: periodEnd,
              }],
            },
            metadata: { principalScope: 'workspace:live', plan: 'price_team' },
          },
        },
      }));
      expect(event).toEqual({
        provider: 'stripe',
        id: `evt_modern_${testCase.type}`,
        customerId: 'cus_live',
        subscriptionId: 'sub_live_modern',
        principalScope: 'workspace:live',
        plan: 'price_team',
        status: testCase.expectedStatus,
        occurredAt: new Date(timestamp * 1000).toISOString(),
        periodStart: new Date(periodStart * 1000).toISOString(),
        periodEnd: new Date(periodEnd * 1000).toISOString(),
        rawType: testCase.type,
        cancelAtPeriodEnd: testCase.cancelAtPeriodEnd,
      });
    }

    // Legacy top-level period fields still work in live mode and emit cancelAtPeriodEnd.
    await expect(provider.verifyWebhook?.(signPayload({
      id: 'evt_legacy',
      type: 'customer.subscription.updated',
      created: timestamp,
      livemode: true,
      data: {
        object: {
          id: 'sub_live_legacy',
          customer: 'cus_live',
          status: 'active',
          livemode: true,
          cancel_at_period_end: true,
          current_period_start: periodStart,
          current_period_end: periodEnd,
          metadata: { principalScope: 'workspace:live', plan: 'price_team' },
        },
      },
    }))).resolves.toMatchObject({
      periodStart: new Date(periodStart * 1000).toISOString(),
      periodEnd: new Date(periodEnd * 1000).toISOString(),
      cancelAtPeriodEnd: true,
    });

    // Multi-item Managed Payments live subscription picks the base item even when seat appears first.
    await expect(provider.verifyWebhook?.(signPayload({
      id: 'evt_live_managed',
      type: 'customer.subscription.updated',
      created: timestamp,
      livemode: true,
      data: {
        object: {
          id: 'sub_live_managed',
          customer: 'cus_live',
          status: 'active',
          livemode: true,
          cancel_at_period_end: true,
          managed_payments: { enabled: true },
          metadata: { principalScope: 'workspace:live', plan: 'fallback-plan' },
          items: {
            has_more: false,
            data: [
              {
                quantity: 3,
                current_period_start: periodStart - 300,
                current_period_end: periodEnd - 300,
                price: { livemode: true, metadata: { archimancy_catalog: 'app', archimancy_plan_id: 'team', archimancy_price_component: 'seat' } },
              },
              {
                quantity: 1,
                current_period_start: periodStart,
                current_period_end: periodEnd,
                price: { livemode: true, metadata: { archimancy_catalog: 'app', archimancy_plan_id: 'team', archimancy_price_component: 'base' } },
              },
            ],
          },
        },
      },
    }))).resolves.toMatchObject({
      catalog: 'app',
      plan: 'team',
      periodStart: new Date(periodStart * 1000).toISOString(),
      periodEnd: new Date(periodEnd * 1000).toISOString(),
      cancelAtPeriodEnd: true,
    });

    // Live Managed Payments rejects a test-mode price item.
    await expect(provider.verifyWebhook?.(signPayload({
      id: 'evt_live_managed_bad_price',
      type: 'customer.subscription.updated',
      created: timestamp,
      livemode: true,
      data: {
        object: {
          id: 'sub_live_managed',
          customer: 'cus_live',
          status: 'active',
          livemode: true,
          managed_payments: { enabled: true },
          metadata: { principalScope: 'workspace:live', plan: 'fallback-plan' },
          items: {
            has_more: false,
            data: [{
              quantity: 1,
              current_period_start: periodStart,
              current_period_end: periodEnd,
              price: { livemode: false, metadata: { archimancy_catalog: 'app', archimancy_plan_id: 'team', archimancy_price_component: 'base' } },
            }],
          },
        },
      },
    }))).rejects.toThrow('does not belong to a live plan');
  });

  it('enforces fail-closed livemode matching on event and object in both live and sandbox modes', async () => {
    const timestamp = 1_767_225_600;
    const baseObject = (livemode?: boolean) => ({
      id: 'sub_mode',
      customer: 'cus_mode',
      status: 'active',
      ...(livemode === undefined ? {} : { livemode }),
      managed_payments: { enabled: true },
      metadata: { principalScope: 'workspace:mode', plan: 'team' },
      items: {
        has_more: false,
        data: [{
          quantity: 1,
          current_period_start: timestamp - 60,
          current_period_end: timestamp + 60,
          price: { livemode: livemode ?? true, metadata: { archimancy_catalog: 'app', archimancy_plan_id: 'team', archimancy_price_component: 'base' } },
        }],
      },
    });
    const signPayload = (payload: object) => {
      const text = JSON.stringify(payload);
      const signature = createHmac('sha256', 'whsec_testsecret')
        .update(`${timestamp}.${text}`)
        .digest('hex');
      return {
        body: new TextEncoder().encode(text),
        headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` },
      };
    };

    const liveProvider = StripePayments.fromSecret({
      secrets: { apiKey: { name: 'stripe', key: 'apiKey' }, webhookSecret: { name: 'stripe', key: 'webhookSecret' } },
      async resolveSecret() { return 'whsec_testsecret'; },
      clock: () => new Date(timestamp * 1000),
    });
    await expect(liveProvider.verifyWebhook?.(signPayload({
      id: 'evt_test_to_live', type: 'customer.subscription.created', created: timestamp, livemode: false,
      data: { object: baseObject(false) },
    }))).rejects.toBeInstanceOf(StripeWebhookAuthenticationError);
    await expect(liveProvider.verifyWebhook?.(signPayload({
      id: 'evt_missing_to_live', type: 'customer.subscription.created', created: timestamp,
      data: { object: baseObject(true) },
    }))).rejects.toBeInstanceOf(StripeWebhookAuthenticationError);
    await expect(liveProvider.verifyWebhook?.(signPayload({
      id: 'evt_mismatch_obj_live', type: 'customer.subscription.created', created: timestamp, livemode: true,
      data: { object: baseObject(false) },
    }))).rejects.toBeInstanceOf(StripeWebhookAuthenticationError);
    await expect(liveProvider.verifyWebhook?.(signPayload({
      id: 'evt_missing_obj_live', type: 'customer.subscription.created', created: timestamp, livemode: true,
      data: { object: baseObject(undefined) },
    }))).rejects.toBeInstanceOf(StripeWebhookAuthenticationError);

    const sandboxProvider = StripePayments.fromSandbox({
      environment: 'test',
      apiKey: 'sk_test_123456',
      publishableKey: 'pk_test_123456',
      webhookSecret: 'whsec_testsecret',
    }, { clock: () => new Date(timestamp * 1000) });
    await expect(sandboxProvider.verifyWebhook?.(signPayload({
      id: 'evt_live_to_sandbox', type: 'customer.subscription.created', created: timestamp, livemode: true,
      data: { object: baseObject(true) },
    }))).rejects.toBeInstanceOf(StripeWebhookAuthenticationError);
    await expect(sandboxProvider.verifyWebhook?.(signPayload({
      id: 'evt_missing_to_sandbox', type: 'customer.subscription.created', created: timestamp,
      data: { object: baseObject(false) },
    }))).rejects.toBeInstanceOf(StripeWebhookAuthenticationError);
    await expect(sandboxProvider.verifyWebhook?.(signPayload({
      id: 'evt_mismatch_obj_sandbox', type: 'customer.subscription.created', created: timestamp, livemode: false,
      data: { object: baseObject(true) },
    }))).rejects.toBeInstanceOf(StripeWebhookAuthenticationError);
  });

  it('supports modern items.data[0].current_period_end and legacy top-level in live cancelSubscription, observation, and refreshWebhookSubscription', async () => {
    const timestamp = 1_767_225_600;
    const modernEnd = 1_769_904_000;
    const legacyEnd = 1_772_323_200;
    let subscriptionResponse: object = {
      id: 'sub_live_modern',
      customer: 'cus_live',
      status: 'active',
      livemode: true,
      cancel_at_period_end: true,
      metadata: { principalScope: 'workspace:live', plan: 'price_team', archimancyCancellationId: 'cancel-1' },
      items: { data: [{ current_period_start: timestamp, current_period_end: modernEnd }] },
    };
    const fetchMock: typeof fetch = Object.assign(async () => Response.json(subscriptionResponse), { preconnect() {} });
    const provider = StripePayments.fromSecret({
      endpoint: 'https://api.stripe.test/v1',
      secrets: { apiKey: { name: 'stripe', key: 'apiKey' }, webhookSecret: { name: 'stripe', key: 'webhookSecret' } },
      async resolveSecret() { return 'sk_live_secret'; },
      fetch: fetchMock,
      clock: () => new Date(timestamp * 1000),
    });

    await expect(provider.cancelSubscription?.({
      principalScope: 'workspace:live',
      providerSubscriptionId: 'sub_live_modern',
      timing: 'periodEnd',
      idempotencyKey: 'cancel-1',
    })).resolves.toMatchObject({
      cancelled: true,
      effectiveAt: new Date(modernEnd * 1000).toISOString(),
    });
    await expect(provider.dispatchSubscriptionCancellation?.({
      principalScope: 'workspace:live',
      providerSubscriptionId: 'sub_live_modern',
      timing: 'periodEnd',
      idempotencyKey: 'cancel-1',
    })).resolves.toMatchObject({
      providerCallEntered: true,
      outcome: 'applied',
      result: { effectiveAt: new Date(modernEnd * 1000).toISOString() },
    });
    await expect(provider.observeSubscriptionCancellation?.({
      principalScope: 'workspace:live',
      providerSubscriptionId: 'sub_live_modern',
      timing: 'periodEnd',
      idempotencyKey: 'cancel-1',
    })).resolves.toMatchObject({
      state: 'applied',
      effectiveAt: new Date(modernEnd * 1000).toISOString(),
    });

    if (!provider.refreshWebhookSubscription) throw new Error('Expected live provider to expose refreshWebhookSubscription.');
    const refreshed = await provider.refreshWebhookSubscription({
      provider: 'stripe',
      id: 'evt_live_1',
      customerId: 'cus_live',
      subscriptionId: 'sub_live_modern',
      principalScope: 'workspace:live',
      plan: 'price_team',
      status: 'active',
      occurredAt: new Date(timestamp * 1000).toISOString(),
      periodStart: new Date(timestamp * 1000).toISOString(),
      periodEnd: new Date(modernEnd * 1000).toISOString(),
      rawType: 'customer.subscription.updated',
    });
    expect(refreshed).toMatchObject({
      provider: 'stripe',
      subscriptionId: 'sub_live_modern',
      periodEnd: new Date(modernEnd * 1000).toISOString(),
      cancelAtPeriodEnd: true,
    });

    // Legacy top-level current_period_end still works for cancelSubscription.
    subscriptionResponse = {
      id: 'sub_live_legacy',
      status: 'active',
      livemode: true,
      cancel_at_period_end: true,
      current_period_end: legacyEnd,
    };
    await expect(provider.cancelSubscription?.({
      principalScope: 'workspace:live',
      providerSubscriptionId: 'sub_live_legacy',
      timing: 'periodEnd',
      idempotencyKey: 'cancel-legacy',
    })).resolves.toMatchObject({
      effectiveAt: new Date(legacyEnd * 1000).toISOString(),
    });

    // Fail closed when refreshWebhookSubscription receives a non-live subscription in live mode.
    subscriptionResponse = {
      id: 'sub_live_modern',
      customer: 'cus_live',
      status: 'active',
      livemode: false,
      metadata: { principalScope: 'workspace:live', plan: 'price_team' },
      items: { data: [{ current_period_start: timestamp, current_period_end: modernEnd }] },
    };
    await expect(provider.refreshWebhookSubscription(refreshed)).rejects.toThrow('Stripe did not return a live subscription.');
  });
});
