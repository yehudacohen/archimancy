# Billing exact target and generation

## Plan metadata and sandbox payments

A paid plan can declare a `promotion` with a name, eligible billing intervals,
`eligibility: 'new-subscribers'`, an offer window, and one benefit. Discounts
take a percentage or a fixed amount in the plan currency's minor units off the
base price. They apply once, for a number of the selected billing periods, or
forever. A trial covers the base price and any additional seats for a number
of days before recurring charges begin.

```ts
promotion: {
  name: 'Introductory offer',
  intervals: ['month'],
  eligibility: 'new-subscribers',
  window: { startsAt: '2027-01-01T00:00:00.000Z', endsAt: '2027-03-02T00:00:00.000Z' },
  benefit: { kind: 'percent', percentOff: 50, duration: { kind: 'periods', periods: 3 } },
}
```

Use `parseBillingPlanPromotion` for JSON input. `window: null` keeps authored
terms unscheduled. Use `billingPromotionWindowOpen` in plan reads and
`billingPlanCheckoutPromotion` with the selected price interval server-side.
The start is inclusive and the end is exclusive for new Checkout sessions.
The window governs offer availability. Redeemed discounts retain their own
billing duration, and a trial already offered follows its Checkout session.

Catalog plan mode reports missing coupons and promotion codes for scheduled
discounts, including upcoming offers. Apply creates them in the sandbox.
Stripe measures repeating coupons in months, including twelve months per
annual billing period. Checkout verifies the matching price, coupon and
promotion code. The code also enforces Stripe's first-transaction restriction.
For a free trial Checkout sends the trial length on the subscription and
Stripe collects payment details for the first bill. Billing omits the offer
for scopes with a retained subscription. For mapped customers the Stripe
adapter also checks provider history, including cancelled subscriptions.
[Stripe coupons and promotion codes](https://docs.stripe.com/billing/subscriptions/coupons)
[Stripe Checkout trials](https://docs.stripe.com/payments/checkout/free-trials)

`defineBillingPlanCatalog` admits an application catalog with ordered plan
IDs, scope kinds, capabilities, and recurring prices. A seat-based plan
defines a base price, an included seat count, and a price for each additional
seat. Use `billingPlanCheckoutItems` with the server's current membership
count. `effectiveBillingPlan` reads the matching canonical subscription
projection, with the catalog default as the fallback. Pass
`billingPlanQuota(plan, capability)` to `checkEntitlementQuota` in the
owning read or write transaction. Usage returns a typed `plan_limit`
with the maximum, requested quantity, and optional upgrade.

`StripePayments.fromSandbox` validates the test mode and key prefixes in
the selected private provider constructor. Choose that provider with
`billingWithProvider`. Use `syncBillingCatalog` with mode `plan` to
inspect adds and updates, then `apply` to write the changes. Products
carry catalog ownership metadata. Prices use immutable lookup keys that
include their interval, currency, and amount. Existing subscriptions
retain the price they purchased. Use an eligible product tax code and
enable Managed Payments in the Stripe sandbox.
[Stripe Managed Payments setup](https://docs.stripe.com/payments/managed-payments/set-up)

An optional plan `statementDescriptor` sets Stripe's product
`statement_descriptor` on each billable component. A catalog plan shows
product descriptor updates before apply. Stripe uses its subscription
descriptor order and adds the Link prefix for Managed Payments.
[Stripe subscription descriptors](https://docs.stripe.com/get-started/account/statement-descriptors#subscriptions-and-invoices)
[Managed Payments statement descriptor](https://docs.stripe.com/payments/managed-payments/how-it-works#statement-descriptor)

Declare a signed HTTP webhook with `applicationBillingPaymentEventSchema`,
`applicationBillingPaymentWebhookResultSchema`, `Billing.verifyWebhook`,
and `trustPrincipalScope: true`. This option promotes the required
`principalScope` string from the validated event into the existing command
context after authentication. Match the authorized catalog before calling
`Billing.recordPaymentEvent` from the webhook handler. The gateway
derives the idempotency key from the event ID and Billing keeps the
normalized event in the existing PaymentEvent model.

For a verified event carrying a catalog ID, Billing reads the compatible
provider's current subscription state before projecting it. It verifies that the
subscription identity still matches the signed event and uses the observed
subscription revision to fence concurrent projections and exact effects.
Stripe event delivery order and same-second timestamps cannot identify the
latest state. [Stripe webhook delivery](https://docs.stripe.com/webhooks)

## Existing managed payment bindings

Managed payment operations require an explicit `ARCHIMANCY_PAYMENT_PROVIDER_KIND`
from the selected runtime binding. Missing or blank values refuse with
`archimancy-payment-provider-binding-required` before provider construction or
cached-provider reuse, including identity lookup and checkout. They cannot
produce a simulated payment result. Explicit `local` remains simulated;
explicit `stripe` retains its existing configuration, Secret resolution and
provider behavior. This check does not change existing origin/endpoint defaults,
grant payment authority, or establish live provider or profile qualification.

Subscription mutations that may outlive their admission must carry the complete
target captured by the product intent:

```ts
type BillingSubscriptionTarget = {
  subscriptionId: string;
  principalScope: string;
  provider: string;
  providerSubscriptionId: string;
  generation: string;
};

type BillingSubscriptionExactChangeInput = {
  intentId: string;
  expectedRevision: string;
  target: BillingSubscriptionTarget;
  plan: string;
  timing: 'immediate' | 'periodEnd';
  proration?: 'alwaysInvoice' | 'createProrations' | 'none';
};
```

The billing runtime reads the exact `subscriptionId` and verifies every target
field, including the authoritative `generation`, before calling a provider. It
never resolves a subscription again by principal scope. A missing, replaced,
wrong-provider, wrong-scope or stale-generation target fails before provider
admission.

The caller supplies one stable `intentId` for each logical change or cancellation
and the exact subscription row `expectedRevision` displayed when that intent was
admitted. Billing derives the effect identity from `intentId`. In the same locked
transaction it verifies a new intent's expected revision and stores the intent,
revision, frozen target and generation, operation, canonical payload digest, and
canonical payload. Provider calls receive the effect identity as their idempotency
key, so timeout and restart are reconcilable without browser resubmission.

An identical delivery with the same intent returns or reconciles its original
receipt even when later provider observations advanced the subscription revision.
Changing its revision, target, operation, or payload rejects before provider work.
A new intent at a current later revision gets a distinct effect even when its
payload repeats an earlier request. This permits A to B to A and cancellation after
a resume correction without fabricating a provider, subscription, or generation.

Claim acquisition and release, effect receipt ownership, provider-event
replacement and target/generation checks run through one PostgreSQL transaction
with the subscription row locked as authority. `createBillingPostgresExactStore`
is the standalone production adapter. Application-native installations use
`atomicApplicationNativeModelEdit`, which verifies every declared promoted-model
participant is bound to the same compiler/runtime transaction before its handler
can mutate data. Provider I/O occurs only after claim and receipt commit.

The subscription `generation` represents provider identity replacement, while
`expectedRevision` is the authoritative row revision used for atomic admission.
The provider-effect receipt separately records `pending`, `unknown`, `applied`,
`denied`, `conflict` or `failed`, the logical intent and expected revision, exact
target, provider reference and effective time. Observation must reauthorize the
caller and remains bound to the original target; it never retargets to a replacement
subscription.

An unstructured provider throw is treated as possible provider entry and an
unknown outcome. Only a structured `providerCallEntered: false` result permits a
safe new submission. If observation is unavailable or remains unknown, a current
gateway authority may record an `authorized_no_replay` resolution. That durable
resolution preserves the unknown effect and its audit fields while releasing the
matching fenced claim so later provider replacement can proceed.

The `c742-v3` retained-data migration uses a durable keyset cursor and an
exact-version admission barrier. It never clears a live claim. A guarded row update
defers if a claim appeared after the page read, leaves the checkpoint before that
row, and marks the migration complete only after a later run sees the row claim-free.

Pre-C742 effects retain their effect ID, target, payload, state, dispatch knowledge,
provider receipt and timestamps. Migration marks them
`legacy-target-payload-v1`; it does not assign a new logical intent or expected
revision, delete them, or convert their outcome. Applied receipts remain readable.
Retained pending and unknown effects are completed only through current
reauthorization and `authorized_no_replay` resolution. A later caller-owned intent
may repeat their payload under the current subscription revision and receives a new
`intent-v1` effect.

The initial intent result means admission of the durable intent. Provider-applied
completion is a separate receipt/projection owned by the billing package and its
provider adapter.
