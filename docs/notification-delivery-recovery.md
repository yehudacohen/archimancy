# Notification delivery privacy and recovery

Replies can supply `thread.inReplyTo` and `thread.references` with validated
RFC 5322 message IDs. The final reference must be the selected reply parent.
The request retains the thread as part of its immutable delivery intent and
includes it in the idempotency comparison. Migrate existing request tables
with a nullable `thread jsonb` column before selecting this version.
When SES cannot confirm it accepted a send, the next worker observes an
unknown result and leaves the message for operator review. A new send
requires a new request.

`@archimancy/notifications` owns provider-neutral delivery mechanics. An
application owns recipient policy, rendered content, template selection and
the product event that requests a notification. Identity-provider verification
and recovery mail remains the selected identity provider's courier flow.

## Authority and visibility

Managed delivery requires an explicit `ARCHIMANCY_NOTIFICATION_DELIVERY_KIND`
from its selected runtime binding. Missing or blank values refuse with
`archimancy-notification-delivery-binding-required` before delivery or idempotency
state is recorded, even if a local adapter was previously cached. Explicit
`local` delivery remains inspectable and returns its existing queued receipt;
it does not establish remote delivery. Explicit `smtp` retains its existing
required configuration, Secret resolution and delivery behavior. Legacy
installation projection still emits its explicit local selection when no SMTP
installation configuration is supplied; this runtime check does not qualify
that projection as profile-selected production delivery.

`NotificationRequest` is a required-access native relational model. Its
`principalScope` is copied from the trusted PostgreSQL RLS context by the
managed command kernel; request callers do not select that scope. The physical
database must bind the same context through `postgres.rls(...)`. Generated
migrations enable and force RLS and verify the exact policy before model
traffic starts.

Idempotency is unique on `(principalScope, idempotencyKey)`. Reusing a key with
different rendered bytes in one admitted scope fails closed. The module does
not return its promoted model. Its `status(id)` callable performs the bounded
RLS-scoped lookup and returns only the request identifier, delivery state,
attempt count, provider name, provider observation time and update time. It
never returns the principal scope, address, rendered body, provider message
identifier or last error.

## Durable recovery protocol

The committed request row is the delivery intent. Every attempt reloads that
row and verifies that its exact normalized delivery bytes and principal scope
still match the create event. A terminal `queued`, `delivered` or `failed` row
does not call the provider again.

Before provider I/O, the worker durably changes `pending` to `delivering` and
increments `attempts`. A retry that observes `delivering` or `unknown` first
persists `unknown`; this is evidence that the prior provider outcome was not
durably known, not permission to invent success or failure. The provider is
called again with the same request identifier, idempotency key and rendered
bytes. Provider adapters must retain idempotency durably enough to return the
same receipt after a worker restart.

If provider I/O succeeds but receipt persistence fails, the worker persists
`unknown` when possible and retries. If that second update also fails, the
already committed `delivering` or `unknown` state remains the recovery fence.
A generic provider exception is also `unknown`; only a typed terminal failure
may become `failed`. A provider acknowledgement is an observation, never proof
that a person read the notification.

## Migration and compatibility

Existing applications must generate and review a forward Drizzle migration
after adopting this schema. The migration must:

1. add non-null `principal_scope` with the empty migration sentinel;
2. backfill each retained request from application-owned authority evidence;
3. refuse activation while any row still has the sentinel;
4. replace the former global idempotency index with the scoped unique index;
5. enable and force the selected database's exact RLS policy; and
6. retain request identifiers, idempotency keys, rendered bytes, state,
   attempts and provider receipts unchanged.

The package deliberately cannot infer a retained row's owner. Until an
application supplies that mapping, sentinel rows remain inaccessible under
required RLS. A fresh database receives the scoped schema directly. Neither
path permits assigning legacy private data to a default tenant.

The stored request shape and create-event delivery contract remain readable;
the new scope column is additive. Older workers must be stopped before the new
RLS migration is activated because they do not provide the required trusted
scope or the unknown-outcome recovery protocol. Exact-artifact adoption must
replay request creation, worker restart after provider acceptance, scoped
status reads and cleanup against the selected profile.

## Deliberate limits

The SMTP adapter uses Nodemailer 10.0.12 and requires Node 20 or newer (or the
qualified Bun runtime). Existing SMTP binding, Secret references, TLS policy,
request identities and unknown-outcome semantics are unchanged. Consumers must
rebuild and adopt the exact adapter archive and lock resolution together; do
not substitute an installed-package patch. The dependency closes TLS identity
reuse through a process-global DNS cache and nested-recipient parser exhaustion.
Quoted-recipient comment handling and bounded free-text parsing have neutral
regressions against the real dependency, alongside cached-address TLS identity
isolation. These checks do not establish a live provider acknowledgement or delivery.

The module does not own product notification preferences, matching policy,
campaigns, templates, HTTP authorization or browser presentation. It does not
probe providers to infer an outcome. A provider-specific observation or webhook
may advance a request only through a separately authorized, idempotent
application flow.
