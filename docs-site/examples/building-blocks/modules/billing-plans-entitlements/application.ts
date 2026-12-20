import { app, Database, postgres, TransactionalDatabase, trustedContext, type } from '@archimancy/archimancy';
import {
  applicationBillingCheckoutInputSchema,
  applicationBillingPaymentEventSchema,
  applicationBillingPaymentWebhookResultSchema,
  applicationBillingPortalInputSchema,
  applicationBillingSelfServiceRedirectOutputSchema,
  billing,
  billingPlanQuota,
  effectiveBillingPlan,
  LocalPayments,
  PaymentProvider,
} from '@archimancy/billing';
import { StripePayments } from '@archimancy/billing-stripe';
import { usage } from '@archimancy/usage';
import { plans } from './plans.js';
import { customers, messages, messagesRelations, teams, tickets, ticketsRelations } from './schema.js';

export const application = app('support-inbox', {
  namespace: 'support-inbox',
  spec: type({ profile: "'local' | 'cloud'" }),
  status: type({ ready: 'boolean' }),
});
const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
application.database.bind('support', {
  provider,
  schema: { teams, customers, tickets, messages, ticketsRelations, messagesRelations },
  migrations: '../drizzle',
  access: postgres.rls({ context: PrincipalScope, column: 'principalScope', default: 'global' }),
});

// Local simulates checkout with no account. The cloud profile uses Stripe; its Secret holds test-mode keys.
application.profile(application.installation.spec, 'profile')
  .provide(PaymentProvider.named('primary'))
  .local(() => LocalPayments.simulated({ origin: 'http://localhost:3000' }))
  .cloud(() => StripePayments.fromSecret({
    secrets: {
      apiKey: { name: 'stripe-test', key: 'apiKey' },
      webhookSecret: { name: 'stripe-test', key: 'webhookSecret' },
    },
    async resolveSecret(reference) {
      const value = process.env[reference.key === 'webhookSecret' ? 'ARCHIMANCY_PAYMENT_WEBHOOK_SECRET' : 'ARCHIMANCY_PAYMENT_API_KEY'];
      if (!value) throw new Error(`Payment secret ${reference.name} is not available to this process.`);
      return value;
    },
  }))
  .exhaustive();

export const Billing = application.include(billing);
export const Usage = application.include(usage);

function scopeOf(context: { readonly trustedContext: Readonly<Record<string, unknown>> }): string {
  const scope = context.trustedContext.principalScope;
  if (typeof scope !== 'string') throw new Error('The request carries no principal scope.');
  return scope;
}
const returnPolicy = { allowedPaths: ['/settings/billing', '/pricing'], defaultPath: '/settings/billing' };

// The signed-in workspace starts a checkout, or lands in the billing portal when it already pays.
const http = application.http('billing', { namespace: 'support-inbox' });
export const startCheckout = http.post('checkout', '/billing/checkout', {
  input: applicationBillingCheckoutInputSchema,
  output: applicationBillingSelfServiceRedirectOutputSchema,
  authorize: (_request, { principal }) => principal.roles?.includes('support-admin') ?? false,
}, async ({ input }, context) => Billing.startSelfServiceCheckout({
  catalog: plans,
  principalScope: scopeOf(context),
  subject: 'workspace',
  request: input,
  idempotencyKey: context.idempotencyKey,
  returnPolicy,
}));

export const openPortal = http.post('portal', '/billing/portal', {
  input: applicationBillingPortalInputSchema,
  output: applicationBillingSelfServiceRedirectOutputSchema,
  authorize: (_request, { principal }) => principal.roles?.includes('support-admin') ?? false,
}, async ({ input }, context) => Billing.openSelfServicePortal({
  principalScope: scopeOf(context),
  request: input,
  idempotencyKey: context.idempotencyKey,
  returnPolicy,
}));

// The payment provider reports subscription changes here. The provider verifies the signature before
// the body is parsed; the event is stored once per provider event ID and projected into Subscription.
export const receivePaymentEvent = http.webhook('payment-events', '/billing/webhooks/payments', {
  event: applicationBillingPaymentEventSchema,
  output: applicationBillingPaymentWebhookResultSchema,
  authenticate: (request) => Billing.verifyWebhook(request),
  trustPrincipalScope: true,
}, async ({ input }) => Billing.recordPaymentEvent(input));

// Turn the current subscription into entitlements that admission checks read.
async function grantPlan(subscription: {
  readonly id: string; readonly principalScope: string; readonly planId: string;
  readonly status: string; readonly periodEnd: string; readonly revision: string;
}) {
  const plan = effectiveBillingPlan(plans, 'workspace', subscription);
  const now = new Date().toISOString();
  for (const capability of Object.keys(plan.limits)) {
    const { limit } = billingPlanQuota(plan, capability);
    const id = `${subscription.id}:${capability}:${subscription.revision}`;
    const current = await Usage.Entitlement.find({ where: { principalScope: subscription.principalScope, capability }, limit: 20 });
    if (current.some((row) => row.value.id === id)) continue;
    // End the previous grant first: two active grants for one capability are refused at admission.
    for (const row of current) {
      if (row.value.validUntil === null || row.value.validUntil > now) {
        await Usage.Entitlement.update({ identity: row.identity, patch: { validUntil: now } });
      }
    }
    await Usage.Entitlement.create({
      id,
      principalScope: subscription.principalScope,
      capability,
      limit,
      period: 'subscription',
      constraints: { planId: plan.id },
      authorityRevision: subscription.revision,
      validFrom: now,
      validUntil: subscription.status === 'active' ? subscription.periodEnd : null,
    });
  }
}

export const GrantNewPlan = Billing.Subscription.on.create({
  processor: { replicas: 1, concurrency: 2 },
  retry: { maxAttempts: 8, initialDelayMs: 500, maxDelayMs: 30_000, deadLetter: true },
}, async function grantNewPlan(created) {
  await grantPlan(created.value);
});

export const GrantChangedPlan = Billing.Subscription.on.update({
  processor: { replicas: 1, concurrency: 2 },
  retry: { maxAttempts: 8, initialDelayMs: 500, maxDelayMs: 30_000, deadLetter: true },
}, async function grantChangedPlan(updated) {
  if (updated.changed.some((field) => field === 'planId' || field === 'status' || field === 'periodEnd')) {
    await grantPlan(updated.current);
  }
});
