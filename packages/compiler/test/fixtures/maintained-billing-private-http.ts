import { type } from '@archimancy/archimancy/dsl';
import {
  applicationBillingCheckoutInputSchema,
  applicationBillingPaymentEventSchema,
  applicationBillingPaymentWebhookResultSchema,
  applicationBillingPortalInputSchema,
  applicationBillingSelfServiceRedirectOutputSchema,
  applicationBillingSubscriptionCancellationInputSchema,
  applicationBillingSubscriptionCancellationOutputSchema,
} from '@archimancy/billing';
import { application, Billing, catalog } from './maintained-billing-private-app.js';

const http = application.http('billing', { maxRequestBodyBytes: 65_536 });

export const StartCheckout = http.post('checkout', '/billing/checkout', {
  input: applicationBillingCheckoutInputSchema,
  output: applicationBillingSelfServiceRedirectOutputSchema,
  authorize: () => true,
}, async ({ input }, context) => Billing.startSelfServiceCheckout({
  catalog,
  principalScope: String(context.trustedContext.principalScope ?? 'account:1'),
  subject: 'account',
  request: input,
  idempotencyKey: context.idempotencyKey,
  returnPolicy: { allowedPaths: ['/pricing', '/account'], defaultPath: '/account' },
}));

export const OpenPortal = http.post('portal', '/billing/portal', {
  input: applicationBillingPortalInputSchema,
  output: applicationBillingSelfServiceRedirectOutputSchema,
  authorize: () => true,
}, async ({ input }, context) => Billing.openSelfServicePortal({
  principalScope: String(context.trustedContext.principalScope ?? 'account:1'),
  request: input,
  idempotencyKey: context.idempotencyKey,
  returnPolicy: { allowedPaths: ['/pricing', '/account'], defaultPath: '/account' },
}));

export const ReceivePaymentEvent = http.webhook('receive', '/webhooks/payments', {
  event: applicationBillingPaymentEventSchema,
  output: applicationBillingPaymentWebhookResultSchema,
  trustPrincipalScope: true,
  authenticate: Billing.verifyWebhook,
}, async ({ input }) => Billing.recordPaymentEvent(input));

export const ReceiveWrappedPaymentEvent = http.webhook('receive-wrapped', '/webhooks/payments-wrapped', {
  event: applicationBillingPaymentEventSchema,
  output: applicationBillingPaymentWebhookResultSchema,
  trustPrincipalScope: true,
  authenticate: request => Billing.verifyWebhook(request),
}, async ({ input }) => Billing.recordPaymentEvent(input));

const syncOutputSchema = type('unknown[]');

export const SyncCatalog = http.post('sync-catalog', '/billing/sync-catalog', {
  input: type({ mode: "'plan' | 'apply'" }),
  output: syncOutputSchema,
  authorize: () => true,
}, async ({ input }) => [...(await Billing.syncBillingCatalog({
  catalog,
  mode: input.mode,
}))]);

export const CancelSubscription = http.post('cancel', '/billing/cancel', {
  input: applicationBillingSubscriptionCancellationInputSchema,
  output: applicationBillingSubscriptionCancellationOutputSchema,
  authorize: () => true,
}, async ({ input }, context) => Billing.cancelSubscription({
  principalScope: String(context.trustedContext.principalScope ?? 'account:1'),
  timing: input.timing,
  idempotencyKey: context.idempotencyKey,
}));

export const maintainedBillingApplication = application.composition;
