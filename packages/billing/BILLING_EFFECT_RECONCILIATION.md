# Exact subscription effect contract

An exact change or cancellation is admitted under the frozen
`subscriptionId`, provider, provider subscription identity, and generation.
The durable `SubscriptionEffect` row is the receipt authority. Its unique
effect identity makes concurrent identical callers converge on that row;
different payloads, targets, providers, or generations fail before provider
I/O.

`dispatchState` records the last durable knowledge at the provider boundary:
`reserved`, `dispatch_started`, or `provider_outcome`. It is separate from the
business outcome (`pending`, `unknown`, `applied`, `denied`, `conflict`, or
`failed`). Provider I/O is always outside model transaction hooks.

`observeSubscriptionEffect` requires a current row from
`BillingObservationAuthorization`. Billing compares its authority identity,
principal identity, principal scope, fixed observation scope, version, expiry,
signature, effect identity and complete target. Missing, inactive, expired,
forged or superseded rows fail closed. The original effect idempotency key is
then passed to the provider's point-observation operation. Observation may advance
a pending or unknown receipt from authoritative provider evidence, but it never
submits a replacement request. Observer transport failures are written back to
the same durable receipt with retryable error information; the prior pending or
unknown state is returned.

Exact dispatch and provider-identity replacement coordinate through the durable
Subscription row. Reservation locks that row, checks the completed migration
barrier and exact generation, creates or joins the effect, and installs a lease
with a random owner and monotonically increasing epoch in the same database
transaction. Webhook projection checks the claim again inside its Subscription
edit. It cannot commit a replacement after an earlier unlocked read.

An expired lease permits takeover only for the same effect. The successor first
observes the provider by the original idempotency key; it dispatches only after
an authoritative `not_found`. Unknown results remain claimed. Completion and
cleanup compare the effect identity, owner and epoch, so a predecessor cannot
erase a successor. Provider I/O remains outside model transaction hooks.

Exact-capable adapters implement structured `dispatchSubscriptionChange` and
`dispatchSubscriptionCancellation` results. Validation, missing methods and
pre-I/O failures return `providerCallEntered: false`; entered calls return either
an applied result or unknown outcome. Supported adapters do not throw across
this boundary. A raw throw or malformed result is a contract failure and remains
reserved/failed. The Stripe adapter completes validation and price lookup before
the mutating request, and reports any later transport loss as entered/unknown.

The `Subscription.generation` column defaults retained rows to `1`. A provider
identity replacement advances it, preserving the subscription id while making
old effect targets stale. Existing retained rows must be migrated with the
default before exact commands are enabled; no replacement effect may reuse the
old generation. `migrateBillingRetainedRows` advances bounded keyset pages and
persists subscription/effect cursors through compare-and-set checkpoints. It is
idempotent, backfills absent generation, clears legacy unfenced claims, marks
rows without recoverable payload conflict/retired, and completes the `c700-v2`
barrier only after both row sets are exhausted. Exact admission checks that
barrier and each retained row marker in its claim transaction.
