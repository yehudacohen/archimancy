import {
  app,
  applicationGraphFor,
  applicationProviderPrivateRuntimeFor,
  postgres,
  trustedContext,
} from '@archimancy/archimancy';
import {
  ApplicationRequestError,
  ApplicationWebhookRefusalError,
  applicationWebhookRefusal,
  validateApplicationGraph,
} from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { type } from 'arktype';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ApplicationPaymentProvider,
  applicationBillingCheckoutInputSchema,
  applicationBillingPortalInputSchema,
  applicationBillingPublicCatalogPlanSchema,
  applicationBillingSelfServiceRedirectOutputSchema,
  applicationBillingSelfServiceSummarySchema,
  applyBillingCatalogEntitlementOverrides,
  billingPlanQuotaVersionId,
  billingWithProvider,
  defineBillingPlanCatalog,
  disabledPaymentCapability,
  disabledPaymentProvider,
  disabledPayments,
  LocalPayments,
  openBillingSelfServicePortal,
  PaymentProvider,
  Payments,
  projectBillingSelfServiceSummary,
  readBillingPublicCatalog,
  readBillingSelfServiceSummary,
  resolveBillingReturnPath,
  resolveBillingReturnUrl,
  startBillingSelfServiceCheckout,
  withPaymentReturnOrigin,
} from '../src/index.js';
import { applicationPaymentProviderRuntime } from '../src/runtime-contract.js';

const databases: PGlite[] = [];
afterEach(async () => {
  await Promise.all(databases.splice(0).map(database => database.close()));
});

const promotionWindow = {
  startsAt: '2027-01-01T00:00:00.000Z',
  endsAt: '2027-03-01T00:00:00.000Z',
} as const;

const neutralCatalog = defineBillingPlanCatalog({
  version: 1,
  namespace: 'neutral',
  defaultPlanId: 'free',
  plans: [
    {
      id: 'free',
      name: 'Free',
      subject: 'account',
      limits: { records: 5, alerts: 2 },
      features: { exports: false, api: false },
      price: null,
    },
    {
      id: 'pro',
      name: 'Pro',
      subject: 'account',
      limits: { records: 500, alerts: null },
      features: { exports: true, api: false },
      promotion: {
        name: 'Launch discount',
        intervals: ['month'],
        eligibility: 'new-subscribers',
        window: promotionWindow,
        benefit: { kind: 'percent', percentOff: 25, duration: { kind: 'periods', periods: 3 } },
      },
      price: { currency: 'usd', base: { month: 1500, year: 15000 } },
    },
    {
      id: 'enterprise',
      name: 'Enterprise',
      subject: 'account',
      limits: { records: null, alerts: null },
      features: { exports: true, api: true },
      price: { currency: 'usd', base: { month: 5000, year: 50000 } },
    },
    {
      id: 'team',
      name: 'Team',
      subject: 'workspace',
      limits: { records: null, alerts: 100 },
      features: { exports: true, api: true },
      price: {
        currency: 'usd',
        base: { month: 3000, year: 30000 },
        extraSeat: { month: 800, year: 8000 },
        includedSeats: 2,
      },
    },
  ],
});

async function createSelfServiceDatabase() {
  const engine = new PGlite();
  databases.push(engine);
  await engine.exec(`
    CREATE TABLE archimancy_subscriptions (
      id text PRIMARY KEY,
      principal_scope text NOT NULL,
      plan_id text NOT NULL,
      provider text NOT NULL,
      provider_customer_id text NOT NULL,
      provider_subscription_id text NOT NULL,
      status text NOT NULL,
      catalog_version_id text,
      cancel_at_period_end boolean NOT NULL DEFAULT false,
      scheduled_catalog_version_id text,
      scheduled_change_at timestamptz,
      period_start timestamptz NOT NULL,
      period_end timestamptz NOT NULL,
      provider_occurred_at timestamptz NOT NULL,
      generation text NOT NULL DEFAULT '1',
      migration_version text,
      effect_claim_id text,
      effect_claim_state text,
      effect_claim_owner text,
      effect_claim_epoch bigint NOT NULL DEFAULT 0,
      effect_claim_lease_expires_at timestamptz,
      revision text NOT NULL DEFAULT '1',
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE archimancy_billing_customers (
      id text PRIMARY KEY,
      principal_scope text NOT NULL,
      provider text NOT NULL,
      provider_customer_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE archimancy_billing_catalog_entitlements (
      id text PRIMARY KEY,
      catalog_version_id text NOT NULL,
      capability text NOT NULL,
      enabled boolean NOT NULL DEFAULT true,
      quantity_limit bigint,
      constraints jsonb NOT NULL DEFAULT '{}'::jsonb
    );
  `);
  return { engine, db: drizzle(engine) };
}

describe('billing disabled payments and capability constructors', () => {
  it('constructs fail-closed disabled providers with identity and managed runtime binding', async () => {
    expect(Payments.disabled).toBe(disabledPayments);
    expect(Payments.disabledCapability).toBe(disabledPaymentCapability);
    expect(Payments.simulated).toBe(LocalPayments.simulated);
    expect(Payments.withReturnOrigin).toBe(withPaymentReturnOrigin);
    expect(Object.isFrozen(Payments)).toBe(true);

    expect(PaymentProvider.accepts?.(disabledPaymentProvider)).toBe(true);
    await expect(disabledPaymentProvider.identity?.()).resolves.toBe('disabled');
    expect(applicationPaymentProviderRuntime(disabledPaymentProvider)).toEqual({
      env: { ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'disabled' },
    });

    const custom = Payments.disabled({
      provider: 'payments-offline',
      status: 412,
      code: 'payments_disabled',
      webhookError: () => new Error('webhook_rejected_disabled'),
    });
    expect(PaymentProvider.accepts?.(custom)).toBe(true);
    expect(custom.provider).toBe('payments-offline');
    await expect(custom.identity?.()).resolves.toBe('payments-offline');
    expect(applicationPaymentProviderRuntime(custom)).toBeUndefined();

    await expect(custom.startCheckout({
      principalScope: 'account:1',
      plan: 'pro',
      returnTo: '/account',
      idempotencyKey: 'chk-1',
    })).rejects.toMatchObject({ status: 412, code: 'payments_disabled' });
    await expect(custom.openPortal({
      principalScope: 'account:1',
      providerCustomerId: 'cus_1',
      returnTo: '/account',
      idempotencyKey: 'prt-1',
    })).rejects.toMatchObject({ status: 412, code: 'payments_disabled' });
    await expect(custom.syncCatalog?.({ catalog: neutralCatalog, mode: 'plan' }))
      .rejects.toMatchObject({ status: 412, code: 'payments_disabled' });
    await expect(custom.verifyWebhook?.({ body: new Uint8Array(), headers: {} }))
      .rejects.toThrow('webhook_rejected_disabled');

    expect(() => Payments.disabled({ provider: '   ' })).toThrow(/identity/);
    expect(() => Payments.disabled({ status: 200 })).toThrow(/4xx/);
    expect(() => Payments.disabled({ status: 503 })).toThrow(/4xx/);
    expect(() => Payments.disabled({ code: '' })).toThrow(/error code/);
  });

  it('binds disabledPaymentCapability cleanly into an Archimancy profile graph with self-service operations', () => {
    const application = app('neutral-billing-self-service', {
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
      .local(() => Payments.disabledCapability(CustomPayments, { id: 'neutral.payments.local.v1' }))
      .disabled(() => Payments.disabledCapability(CustomPayments, {
        provider: 'billing-disabled',
        id: 'neutral.payments.disabled.v1',
      }))
      .exhaustive();

    const Billing = application.include(billingWithProvider(CustomPayments));
    const http = application.http('billing', { maxRequestBodyBytes: 65_536 });
    http.post('checkout', '/billing/checkout', {
      input: applicationBillingCheckoutInputSchema,
      output: applicationBillingSelfServiceRedirectOutputSchema,
      authorize: () => true,
    }, async ({ input }, context) => Billing.startSelfServiceCheckout({
      catalog: neutralCatalog,
      principalScope: String(context.trustedContext.principalScope ?? 'account:1'),
      subject: 'account',
      request: input,
      idempotencyKey: context.idempotencyKey,
      returnPolicy: { allowedPaths: ['/pricing', '/account'], defaultPath: '/account' },
    }));
    http.post('portal', '/billing/portal', {
      input: applicationBillingPortalInputSchema,
      output: applicationBillingSelfServiceRedirectOutputSchema,
      authorize: () => true,
    }, async ({ input }, context) => Billing.openSelfServicePortal({
      principalScope: String(context.trustedContext.principalScope ?? 'account:1'),
      request: input,
      idempotencyKey: context.idempotencyKey,
      returnPolicy: { allowedPaths: ['/pricing', '/account'], defaultPath: '/account' },
    }));

    expect(Billing.readSelfServiceSummary).toBeTypeOf('function');
    expect(Billing.startSelfServiceCheckout).toBeTypeOf('function');
    expect(Billing.openSelfServicePortal).toBeTypeOf('function');
    const graph = applicationGraphFor(application.composition);
    expect(graph && validateApplicationGraph(graph)).toEqual([]);
  });

  it('forwards webhookError through disabledPaymentCapability as serializable auth refusal parameters', async () => {
    const token = PaymentProvider.named('webhook-auth-disabled');
    const byReason = disabledPaymentCapability(token, {
      provider: 'billing-disabled',
      webhookError: 'authentication-failed',
    });
    const byDescriptor = disabledPaymentCapability(token, {
      provider: 'billing-disabled',
      webhookError: { reason: 'authentication-failed', message: 'Billing webhooks are disabled.' },
    });
    const byFactory = disabledPaymentCapability(token, {
      provider: 'billing-disabled',
      webhookError: () => new ApplicationWebhookRefusalError('authentication-failed', 'Disabled payment webhook.'),
    });

    for (const [capability, expectedMessage] of [
      [byReason, 'Webhook request refused: authentication-failed.'],
      [byDescriptor, 'Billing webhooks are disabled.'],
      [byFactory, 'Disabled payment webhook.'],
    ] as const) {
      const privateRuntime = applicationProviderPrivateRuntimeFor(capability);
      expect(privateRuntime).toBeDefined();
      if (!privateRuntime) continue;
      // Parameters must remain pure JSON so compiled provider bundles can materialize the refusal.
      expect(privateRuntime.contract.parameters).toMatchObject({
        provider: 'billing-disabled',
        status: 409,
        code: 'billing_unavailable',
        webhookError: { reason: 'authentication-failed' },
      });
      expect(privateRuntime.contract.construct.source).toContain('webhookError');
      const serialized = JSON.parse(JSON.stringify(privateRuntime.contract.parameters));
      const invokeConstruct = new Function(
        'disabledPayments',
        `return (${privateRuntime.contract.construct.source});`,
      )(disabledPayments);
      const constructed = await invokeConstruct({
        parameters: serialized,
        environment: {},
        secretFiles: {},
      });
      if (!PaymentProvider.accepts?.(constructed)) {
        throw new Error('Expected constructed disabled payment provider.');
      }
      // typecast: PaymentProvider.accepts validated the constructed disabled payment provider above.
      const provider = constructed as ApplicationPaymentProvider;
      await expect(provider.startCheckout({
        principalScope: 'account:1',
        plan: 'pro',
        returnTo: '/account',
        idempotencyKey: 'chk-disabled-1',
      })).rejects.toMatchObject({ status: 409, code: 'billing_unavailable' });

      let caught: unknown;
      try {
        await provider.verifyWebhook?.({ body: new Uint8Array(), headers: {} });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ApplicationWebhookRefusalError);
      expect(caught instanceof Error ? caught.message : '').toBe(expectedMessage);
      expect(applicationWebhookRefusal(caught)).toEqual({
        status: 401,
        error: 'webhook_authentication_failed',
      });
    }

    expect(() => disabledPaymentCapability(token, {
      webhookError: () => new Error('untyped_non_serializable'),
    })).toThrow(/ApplicationWebhookRefusalError/);
  });
});

describe('safe billing return path and returnOrigin validation', () => {
  it('refuses open-redirect vectors fail-closed and clamps safely when defaultPath is provided', () => {
    const vectors = [
      'https://evil.example/pricing',
      'http://evil.example/pricing',
      '//evil.example/pricing',
      '/\\evil.example/pricing',
      '/pricing/../admin',
      '/pricing/./admin',
      'javascript:alert(1)',
      '/pricing\r\nSet-Cookie: x=1',
      '/pricing#section',
      'pricing',
      '',
    ];
    for (const vector of vectors) {
      expect(() => resolveBillingReturnPath(vector, { allowedPaths: ['/pricing', '/account'] }))
        .toThrow(ApplicationRequestError);
      expect(resolveBillingReturnPath(vector, {
        allowedPaths: ['/pricing', '/account'],
        defaultPath: '/account',
      })).toBe('/account');
    }

    expect(resolveBillingReturnPath('/pricing', { allowedPaths: ['/pricing', '/account'] })).toBe('/pricing');
    expect(() => resolveBillingReturnPath('/pricing?tab=annual', { allowedPaths: ['/pricing'] }))
      .toThrow(ApplicationRequestError);
    expect(resolveBillingReturnPath('/pricing?tab=annual', {
      allowedPaths: ['/pricing'],
      allowSearch: true,
    })).toBe('/pricing?tab=annual');
  });

  it('pins absolute return URLs strictly to returnOrigin and wraps payment providers', async () => {
    expect(resolveBillingReturnUrl('/pricing', {
      returnOrigin: 'https://app.example.test',
      allowedPaths: ['/pricing', '/account'],
    })).toBe('https://app.example.test/pricing');

    expect(resolveBillingReturnUrl('https://app.example.test/pricing', {
      returnOrigin: 'https://app.example.test',
      allowedPaths: ['/pricing', '/account'],
    })).toBe('https://app.example.test/pricing');

    expect(() => resolveBillingReturnUrl('https://evil.example.test/pricing', {
      returnOrigin: 'https://app.example.test',
      allowedPaths: ['/pricing', '/account'],
    })).toThrow(ApplicationRequestError);

    expect(() => resolveBillingReturnUrl('https://user:pass@app.example.test/pricing', {
      returnOrigin: 'https://app.example.test',
      allowedPaths: ['/pricing', '/account'],
    })).toThrow(ApplicationRequestError);

    expect(resolveBillingReturnUrl('https://evil.example.test/pricing', {
      returnOrigin: 'https://app.example.test',
      allowedPaths: ['/pricing', '/account'],
      defaultPath: '/account',
    })).toBe('https://app.example.test/account');

    for (const badOrigin of [
      'javascript:alert(1)',
      'https://user:pass@app.example.test',
      'https://app.example.test/subpath',
      'https://app.example.test?a=1',
      'not-a-url',
    ]) {
      expect(() => resolveBillingReturnUrl('/account', { returnOrigin: badOrigin }))
        .toThrow(/returnOrigin/);
    }

    const receivedReturns: string[] = [];
    const base = LocalPayments.simulated({ origin: 'https://app.example.test' });
    const spyProvider: ApplicationPaymentProvider = {
      ...base,
      async identity() { return 'local'; },
      async startCheckout(input) {
        receivedReturns.push(input.returnTo);
        return base.startCheckout(input);
      },
      async openPortal(input) {
        receivedReturns.push(input.returnTo);
        return base.openPortal(input);
      },
    };
    const wrapped = Payments.withReturnOrigin(spyProvider, {
      returnOrigin: 'https://app.example.test',
      allowedPaths: ['/pricing', '/account'],
    });
    expect(PaymentProvider.accepts?.(wrapped)).toBe(true);
    await expect(wrapped.identity?.()).resolves.toBe('local');
    await wrapped.startCheckout({
      principalScope: 'account:1',
      plan: 'pro',
      returnTo: '/pricing',
      idempotencyKey: 'chk-safe',
    });
    await wrapped.openPortal({
      principalScope: 'account:1',
      providerCustomerId: 'cus_1',
      returnTo: '/account',
      idempotencyKey: 'prt-safe',
    });
    expect(receivedReturns).toEqual([
      'https://app.example.test/pricing',
      'https://app.example.test/account',
    ]);
    await expect(wrapped.startCheckout({
      principalScope: 'account:1',
      plan: 'pro',
      returnTo: '//evil.example.test/phish',
      idempotencyKey: 'chk-evil',
    })).rejects.toMatchObject({ status: 422, code: 'billing_return_path_invalid' });
  });
});

describe('self-service principal entitlements and published catalog reads on PostgreSQL', () => {
  it('reads current plan, merged entitlement overrides, quota usage, and provider-agnostic customer presence', async () => {
    const { engine, db } = await createSelfServiceDatabase();
    const freePlanVersion = billingPlanQuotaVersionId(neutralCatalog, 'free');
    const proPlanVersion = billingPlanQuotaVersionId(neutralCatalog, 'pro');
    const accountScopeOverride = billingPlanQuotaVersionId(neutralCatalog, 'pro', 'account:alpha');

    await engine.exec(`
      INSERT INTO archimancy_subscriptions (
        id, principal_scope, plan_id, provider, provider_customer_id, provider_subscription_id,
        status, cancel_at_period_end, period_start, period_end, provider_occurred_at
      ) VALUES (
        'sub-alpha', 'account:alpha', 'pro', 'stripe', 'cus_secret_alpha', 'sub_secret_alpha',
        'active', false, '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      );
      INSERT INTO archimancy_billing_customers (id, principal_scope, provider, provider_customer_id) VALUES
        ('cus-alpha', 'account:alpha', 'stripe', 'cus_secret_alpha'),
        ('cus-beta', 'account:beta', 'local', 'local_cus_beta'),
        ('cus-disabled', 'account:gamma', 'billing-disabled', 'disabled_cus_gamma');
      INSERT INTO archimancy_billing_catalog_entitlements (id, catalog_version_id, capability, enabled, quantity_limit) VALUES
        ('e1', '${freePlanVersion}', 'records', true, 10),
        ('e2', '${proPlanVersion}', 'records', true, 750),
        ('e3', '${accountScopeOverride}', 'records', true, 1200),
        ('e4', '${accountScopeOverride}', 'alerts', false, 1),
        ('e5', '${proPlanVersion}', 'unknown_cap', true, 99);
    `);

    const alpha = await readBillingSelfServiceSummary(db, {
      catalog: neutralCatalog,
      principalScope: 'account:alpha',
      subject: 'account',
      usage: { records: 1250, alerts: 40 },
    });
    expect(alpha.planId).toBe('pro');
    expect(alpha.isPaid).toBe(true);
    expect(alpha.hasBillingCustomer).toBe(true);
    expect(alpha.limits).toEqual({ records: 1200, alerts: null });
    expect(alpha.quotas).toEqual([
      { capability: 'records', limit: 1200, used: 1250, remaining: 0, exceeded: true },
      { capability: 'alerts', limit: null, used: 40, remaining: null, exceeded: false },
    ]);
    expect(alpha.availableUpgrades).toEqual([{ planId: 'enterprise', name: 'Enterprise' }]);
    expect(alpha.subscription).toMatchObject({
      planId: 'pro',
      status: 'active',
      provider: 'stripe',
      cancelAtPeriodEnd: false,
    });
    // Browser-safe schema validation and strict absence of provider customer/subscription IDs.
    expect(() => applicationBillingSelfServiceSummarySchema.assert({
      planId: alpha.planId,
      name: alpha.name,
      subject: alpha.subject,
      isPaid: alpha.isPaid,
      limits: alpha.limits,
      features: alpha.features,
      quotas: [...alpha.quotas],
      subscription: alpha.subscription,
      hasBillingCustomer: alpha.hasBillingCustomer,
      availableUpgrades: [...alpha.availableUpgrades],
    })).not.toThrow();
    expect(JSON.stringify(alpha)).not.toContain('cus_secret_alpha');
    expect(JSON.stringify(alpha)).not.toContain('sub_secret_alpha');

    // Works for any real provider without hardcoding 'stripe-test'.
    const beta = await readBillingSelfServiceSummary(db, {
      catalog: neutralCatalog,
      principalScope: 'account:beta',
      subject: 'account',
      usage: { records: 4, alerts: 2 },
    });
    expect(beta.planId).toBe('free');
    expect(beta.isPaid).toBe(false);
    expect(beta.hasBillingCustomer).toBe(true);
    expect(beta.limits).toEqual({ records: 10, alerts: 2 });
    expect(beta.quotas).toEqual([
      { capability: 'records', limit: 10, used: 4, remaining: 6, exceeded: false },
      { capability: 'alerts', limit: 2, used: 2, remaining: 0, exceeded: false },
    ]);
    expect(beta.availableUpgrades).toEqual([
      { planId: 'pro', name: 'Pro' },
      { planId: 'enterprise', name: 'Enterprise' },
    ]);

    // Ignores disabled-provider placeholder customer rows when no explicit provider is requested.
    const gamma = await readBillingSelfServiceSummary(db, {
      catalog: neutralCatalog,
      principalScope: 'account:gamma',
      subject: 'account',
    });
    expect(gamma.hasBillingCustomer).toBe(false);

    // Public catalog merges plan-level overrides only (never principal-scope overrides) and active promotions.
    const publicPlans = await readBillingPublicCatalog(db, {
      catalog: neutralCatalog,
      subject: 'account',
      now: new Date('2027-01-15T00:00:00.000Z'),
    });
    expect(publicPlans.map(plan => plan.planId)).toEqual(['free', 'pro', 'enterprise']);
    expect(publicPlans.find(plan => plan.planId === 'free')?.limits).toEqual({ records: 10, alerts: 2 });
    expect(publicPlans.find(plan => plan.planId === 'pro')?.limits).toEqual({ records: 750, alerts: null });
    expect(publicPlans.find(plan => plan.planId === 'pro')?.activePromotions).toHaveLength(1);
    for (const entry of publicPlans) {
      expect(() => applicationBillingPublicCatalogPlanSchema.assert({
        planId: entry.planId,
        name: entry.name,
        subject: entry.subject,
        isPaid: entry.isPaid,
        limits: entry.limits,
        features: entry.features,
        recurringPrices: entry.recurringPrices.map(price => ({
          component: price.component,
          lookupKey: price.lookupKey,
          interval: price.interval,
          currency: price.currency,
          unitAmount: price.unitAmount,
        })),
      })).not.toThrow();
    }
  });

  it('rejects negative entitlement limits or invalid usage counts during pure projection', () => {
    const version = billingPlanQuotaVersionId(neutralCatalog, 'free');
    expect(() => applyBillingCatalogEntitlementOverrides(neutralCatalog, [{
      catalogVersionId: version,
      capability: 'records',
      enabled: true,
      quantityLimit: -1,
    }])).toThrow(/invalid quantity limit/);

    expect(() => projectBillingSelfServiceSummary({
      catalog: neutralCatalog,
      subject: 'account',
      usage: { records: -3 },
    })).toThrow(/non-negative integer/);
  });

  it('preserves generic BillingPlanCatalog<TPlan> plan and limit types through applyBillingCatalogEntitlementOverrides', () => {
    interface TypedLimits extends Readonly<Record<string, number | null>> {
      readonly records: number | null;
      readonly exports: number | null;
    }
    interface TypedPlan {
      readonly id: string;
      readonly name: string;
      readonly subject: 'account';
      readonly tier: 'free' | 'pro';
      readonly limits: TypedLimits;
      readonly features: { readonly api: boolean };
      readonly price: null;
    }
    const typedCatalog = defineBillingPlanCatalog({
      version: 1,
      namespace: 'typed-neutral',
      defaultPlanId: 'free',
      plans: [
        {
          id: 'free',
          name: 'Free',
          subject: 'account',
          tier: 'free',
          limits: { records: 10, exports: 1 } satisfies TypedLimits,
          features: { api: false },
          price: null,
        } satisfies TypedPlan,
      ],
    });
    const overridden = applyBillingCatalogEntitlementOverrides(typedCatalog, [{
      catalogVersionId: billingPlanQuotaVersionId(typedCatalog, 'free'),
      capability: 'records',
      enabled: true,
      quantityLimit: 42,
    }]);
    const freePlan = overridden.plans[0];
    expect(freePlan).toBeDefined();
    if (!freePlan) return;
    // Compile-time preservation check: typed limits and custom plan metadata stay strongly typed without casts.
    const recordsLimit: number | null = freePlan.limits.records;
    const exportsLimit: number | null = freePlan.limits.exports;
    const tier: 'free' | 'pro' = freePlan.tier;
    expect({ recordsLimit, exportsLimit, tier }).toEqual({
      recordsLimit: 42,
      exportsLimit: 1,
      tier: 'free',
    });
  });
});

describe('browser-callable self-service checkout and portal orchestration', () => {
  it('validates plans, seats, promotions, and return URLs, and redirects paid principals to portal', async () => {
    const startCheckout = vi.fn(async input => ({
      provider: 'local',
      providerCustomerId: 'local_cus_1',
      providerCheckoutId: 'local_chk_1',
      url: `https://checkout.example.test/${input.plan}`,
      mode: 'simulated' as const,
    }));
    const openBillingPortal = vi.fn(async () => ({
      provider: 'local',
      url: 'https://portal.example.test/session-1',
      mode: 'simulated' as const,
    }));

    // New workspace checkout with extra seats and returnOrigin pinning.
    const resolveSeats = vi.fn(async () => 4);
    const workspaceCheckout = await startBillingSelfServiceCheckout({
      billing: {
        startCheckout,
        openBillingPortal,
        Subscription: { find: async () => [] },
      },
      catalog: neutralCatalog,
      principalScope: 'workspace:1',
      subject: 'workspace',
      request: applicationBillingCheckoutInputSchema.assert({
        intentId: 'intent-ws-1',
        plan: 'neutral_team_base_month_usd_3000',
        returnTo: '/pricing',
      }),
      returnPolicy: {
        returnOrigin: 'https://app.example.test',
        allowedPaths: ['/pricing', '/settings/billing'],
      },
      resolveSeats,
    });
    expect(applicationBillingSelfServiceRedirectOutputSchema.assert(workspaceCheckout)).toEqual({
      url: 'https://checkout.example.test/team',
      provider: 'local',
      mode: 'simulated',
      kind: 'checkout',
    });
    expect(resolveSeats).toHaveBeenCalledTimes(1);
    expect(startCheckout).toHaveBeenCalledWith({
      principalScope: 'workspace:1',
      plan: 'team',
      items: [
        { price: 'neutral_team_base_month_usd_3000', quantity: 1 },
        { price: 'neutral_team_seat_month_usd_800', quantity: 2 },
      ],
      returnTo: 'https://app.example.test/pricing',
      idempotencyKey: 'intent-ws-1',
    });

    // Account checkout during active promotion window attaches promotion.
    startCheckout.mockClear();
    await startBillingSelfServiceCheckout({
      billing: {
        startCheckout,
        openBillingPortal,
        Subscription: { find: async () => [] },
      },
      catalog: neutralCatalog,
      principalScope: 'account:new',
      subject: 'account',
      request: {
        intentId: 'intent-promo-1',
        plan: 'neutral_pro_base_month_usd_1500',
        returnTo: '/pricing',
      },
      idempotencyKey: 'server-idemp-1',
      now: () => new Date('2027-01-10T00:00:00.000Z'),
    });
    expect(startCheckout).toHaveBeenCalledWith(expect.objectContaining({
      plan: 'pro',
      idempotencyKey: 'server-idemp-1',
      promotion: expect.objectContaining({
        catalog: 'neutral',
        planId: 'pro',
        interval: 'month',
      }),
    }));

    // Already-paid principal is redirected to portal without invoking resolveSeats or startCheckout.
    startCheckout.mockClear();
    resolveSeats.mockClear();
    const paidRedirect = await startBillingSelfServiceCheckout({
      billing: {
        startCheckout,
        openBillingPortal,
        Subscription: {
          find: async () => [{ value: { planId: 'pro', status: 'active' } }],
        },
      },
      catalog: neutralCatalog,
      principalScope: 'account:paid',
      subject: 'account',
      request: {
        intentId: 'intent-upgrade-1',
        plan: 'neutral_enterprise_base_month_usd_5000',
        returnTo: '/settings/billing',
      },
      returnPolicy: {
        returnOrigin: 'https://app.example.test',
        allowedPaths: ['/pricing', '/settings/billing'],
      },
      resolveSeats,
    });
    expect(paidRedirect).toEqual({
      url: 'https://portal.example.test/session-1',
      provider: 'local',
      mode: 'simulated',
      kind: 'portal',
    });
    expect(startCheckout).not.toHaveBeenCalled();
    expect(resolveSeats).not.toHaveBeenCalled();
    expect(openBillingPortal).toHaveBeenCalledWith({
      principalScope: 'account:paid',
      returnTo: 'https://app.example.test/settings/billing',
      idempotencyKey: 'intent-upgrade-1',
    });

    // Rejects wrong-subject plan lookup key and open-redirect returnTo fail-closed.
    await expect(startBillingSelfServiceCheckout({
      billing: { startCheckout, openBillingPortal },
      catalog: neutralCatalog,
      principalScope: 'account:1',
      subject: 'account',
      request: {
        intentId: 'intent-wrong-subject',
        plan: 'neutral_team_base_month_usd_3000',
        returnTo: '/pricing',
      },
    })).rejects.toMatchObject({ status: 422, code: 'billing_plan_unavailable' });

    await expect(startBillingSelfServiceCheckout({
      billing: { startCheckout, openBillingPortal },
      catalog: neutralCatalog,
      principalScope: 'account:1',
      subject: 'account',
      request: {
        intentId: 'intent-open-redirect',
        plan: 'neutral_pro_base_month_usd_1500',
        returnTo: 'https://evil.example.test/steal',
      },
    })).rejects.toMatchObject({ status: 422, code: 'billing_return_path_invalid' });

    // Standalone portal orchestrator validates returnTo and returns portal redirect.
    openBillingPortal.mockClear();
    const portalResult = await openBillingSelfServicePortal({
      billing: { openBillingPortal },
      principalScope: 'account:paid',
      request: applicationBillingPortalInputSchema.assert({
        intentId: 'portal-intent-1',
        returnTo: '//evil.example.test/phish',
      }),
      returnPolicy: {
        returnOrigin: 'https://app.example.test',
        allowedPaths: ['/pricing', '/account'],
        defaultPath: '/account',
      },
    });
    expect(applicationBillingSelfServiceRedirectOutputSchema.assert(portalResult)).toEqual({
      url: 'https://portal.example.test/session-1',
      provider: 'local',
      mode: 'simulated',
      kind: 'portal',
    });
    expect(openBillingPortal).toHaveBeenCalledWith({
      principalScope: 'account:paid',
      returnTo: 'https://app.example.test/account',
      idempotencyKey: 'portal-intent-1',
    });
  });
});
