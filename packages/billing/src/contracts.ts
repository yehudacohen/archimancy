import { type } from 'arktype';

/** Provider-neutral browser/server contracts shared by every billing surface. */
export const applicationBillingCheckoutInputSchema = type({
  intentId: 'string > 0',
  plan: 'string > 0',
  returnTo: 'string > 0',
});
export const applicationBillingCheckoutOutputSchema = type({
  provider: 'string > 0',
  'providerCustomerId?': 'string > 0',
  providerCheckoutId: 'string > 0',
  mode: "'simulated' | 'live' | 'test'",
  url: 'string > 0',
  'expiresAt?': 'string',
});
export const applicationBillingPortalInputSchema = type({
  intentId: 'string > 0',
  returnTo: 'string > 0',
});
export const applicationBillingPortalOutputSchema = type({
  provider: 'string > 0',
  mode: "'simulated' | 'live' | 'test'",
  url: 'string > 0',
});
export const applicationBillingSubscriptionChangeInputSchema = type({
  intentId: 'string > 0',
  plan: 'string > 0',
  timing: "'immediate' | 'periodEnd'",
});
export const applicationBillingSubscriptionChangeOutputSchema = type({
  provider: 'string > 0',
  providerSubscriptionId: 'string > 0',
  state: "'applied' | 'scheduled'",
  effectiveAt: 'string > 0',
});
export const applicationBillingSubscriptionCancellationInputSchema = type({
  intentId: 'string > 0',
  timing: "'immediate' | 'periodEnd'",
});
export const applicationBillingSubscriptionCancellationOutputSchema = type({
  provider: 'string > 0',
  providerSubscriptionId: 'string > 0',
  cancelled: 'boolean',
  effectiveAt: 'string > 0',
});

/** Exact target captured at intent admission; never resolve a subscription by scope later. */
export const applicationBillingSubscriptionTargetSchema = type({
  subscriptionId: 'string > 0',
  principalScope: 'string > 0',
  provider: 'string > 0',
  providerSubscriptionId: 'string > 0',
  generation: 'string > 0',
});
export const applicationBillingSubscriptionExactChangeInputSchema = type({
  intentId: 'string > 0',
  expectedRevision: 'string > 0',
  target: applicationBillingSubscriptionTargetSchema,
  plan: 'string > 0',
  timing: "'immediate' | 'periodEnd'",
  'proration?': "'alwaysInvoice' | 'createProrations' | 'none'",
});
export const applicationBillingSubscriptionExactCancellationInputSchema = type({
  intentId: 'string > 0',
  expectedRevision: 'string > 0',
  target: applicationBillingSubscriptionTargetSchema,
  timing: "'immediate' | 'periodEnd'",
});
export const applicationBillingSubscriptionEffectObservationSchema = type({
  effectId: 'string > 0',
  'intentId?': 'string > 0',
  'expectedRevision?': 'string > 0',
  operation: "'change' | 'cancel'",
  state: "'pending' | 'unknown' | 'applied' | 'denied' | 'conflict' | 'failed'",
  dispatchState: "'reserved' | 'dispatch_started' | 'provider_outcome'",
  target: applicationBillingSubscriptionTargetSchema,
  'providerReference?': 'string > 0',
  'effectiveAt?': 'string > 0',
  'error?': 'string > 0',
  'resolution?': "'authorized_no_replay'",
  'resolvedAt?': 'string > 0',
  'resolvedAuthorityId?': 'string > 0',
});
export const applicationBillingSubscriptionEffectObservationAuthorizationSchema = type({
  authorityId: 'string > 0',
  principalId: 'string > 0',
  principalScope: 'string > 0',
  scope: "'billing.subscription-effect.observe'",
  authorizationVersion: 'string > 0',
  expiresAt: 'string > 0',
  signature: 'string > 0',
  effectId: 'string > 0',
  target: applicationBillingSubscriptionTargetSchema,
});
export const applicationBillingSubscriptionEffectUnknownResolutionSchema = type({
  effectId: 'string > 0',
  target: applicationBillingSubscriptionTargetSchema,
  reauthorization: applicationBillingSubscriptionEffectObservationAuthorizationSchema,
  reason: 'string > 0',
});
export const applicationBillingSubscriptionResumeInputSchema = type({
  intentId: 'string > 0',
});
export const applicationBillingPaymentEventSchema = type({
  provider: 'string > 0',
  id: 'string > 0',
  customerId: 'string > 0',
  subscriptionId: 'string > 0',
  principalScope: 'string > 0',
  plan: 'string > 0',
  status: "'active' | 'pastDue' | 'cancelled'",
  occurredAt: 'string > 0',
  periodStart: 'string > 0',
  periodEnd: 'string > 0',
  rawType: 'string > 0',
  'catalog?': 'string > 0',
  'cancelAtPeriodEnd?': 'boolean',
});
export const applicationBillingPaymentWebhookResultSchema = type({
  received: 'true',
  eventId: 'string > 0',
});

/** Browser-safe redirect result returned by self-service checkout and portal actions. */
export const applicationBillingSelfServiceRedirectOutputSchema = type({
  url: 'string > 0',
  provider: 'string > 0',
  mode: "'simulated' | 'live' | 'test'",
  kind: "'checkout' | 'portal'",
});

const billingLimitValueSchema = type('number.integer >= 0').or('null');

export const applicationBillingSelfServiceQuotaUsageSchema = type({
  capability: 'string > 0',
  limit: billingLimitValueSchema,
  'used?': 'number.integer >= 0',
  'remaining?': billingLimitValueSchema,
  'exceeded?': 'boolean',
});

export const applicationBillingSelfServiceSubscriptionSchema = type({
  planId: 'string > 0',
  status: 'string > 0',
  provider: 'string > 0',
  cancelAtPeriodEnd: 'boolean',
  'periodStart?': 'string > 0',
  'periodEnd?': 'string > 0',
});

export const applicationBillingSelfServiceUpgradeSchema = type({
  planId: 'string > 0',
  name: 'string > 0',
});

/** Browser-safe self-service view of a principal's current plan, entitlements, quotas and upgrades. */
export const applicationBillingSelfServiceSummarySchema = type({
  planId: 'string > 0',
  name: 'string > 0',
  subject: 'string > 0',
  isPaid: 'boolean',
  limits: { '[string]': billingLimitValueSchema },
  features: { '[string]': 'boolean' },
  quotas: applicationBillingSelfServiceQuotaUsageSchema.array(),
  subscription: applicationBillingSelfServiceSubscriptionSchema.or('null'),
  hasBillingCustomer: 'boolean',
  availableUpgrades: applicationBillingSelfServiceUpgradeSchema.array(),
});

export const applicationBillingPublicCatalogPriceSchema = type({
  component: "'base' | 'seat'",
  lookupKey: 'string > 0',
  interval: "'month' | 'year'",
  currency: 'string > 0',
  unitAmount: 'number.integer > 0',
});

/** Browser-safe published catalog plan entry with effective quota defaults and recurring prices. */
export const applicationBillingPublicCatalogPlanSchema = type({
  planId: 'string > 0',
  name: 'string > 0',
  subject: 'string > 0',
  isPaid: 'boolean',
  limits: { '[string]': billingLimitValueSchema },
  features: { '[string]': 'boolean' },
  recurringPrices: applicationBillingPublicCatalogPriceSchema.array(),
});
