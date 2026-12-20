import {
  field,
  index,
  model,
  pgEnum,
  uniqueIndex,
} from '@archimancy/archimancy/drizzle';

export const applicationSubscriptionState = pgEnum(
  'archimancy_subscription_state',
  [
    'trialing',
    'active',
    'past_due',
    'paused',
    'unpaid',
    'cancelled',
    'incomplete',
  ],
);

export const applicationBillingCatalogVersionState = pgEnum(
  'archimancy_billing_catalog_version_state',
  ['draft', 'published', 'retired'],
);

export const applicationBillingModel = pgEnum(
  'archimancy_billing_model',
  ['flat', 'per_seat', 'metered'],
);

export const applicationBillingUsageDeliveryState = pgEnum(
  'archimancy_billing_usage_delivery_state',
  ['pending', 'delivering', 'delivered', 'failed'],
);

export const applicationBillingSubscriptionEffectState = pgEnum(
  'archimancy_billing_subscription_effect_state',
  ['pending', 'unknown', 'applied', 'denied', 'conflict', 'failed'],
);

/** Durable knowledge of the provider boundary; this is separate from outcome. */
export const applicationBillingSubscriptionEffectDispatchState = pgEnum(
  'archimancy_billing_subscription_effect_dispatch_state',
  ['reserved', 'dispatch_started', 'provider_outcome'],
);

export const applicationBillingPlans = model(
  'archimancy_billing_plans',
  {
    id: field.text('id').primaryKey(),
    name: field.text('name').notNull(),
    description: field.text('description').notNull(),
    interval: field.text('interval').notNull(),
    priceMicrounits: field.bigint('price_microunits', {
      mode: 'number',
    }).notNull(),
    currency: field.text('currency').notNull(),
    capabilities: field.jsonb('capabilities').notNull(),
    sortOrder: field.integer('sort_order').notNull().default(0),
    active: field.boolean('active').notNull().default(true),
    createdAt: field.timestamp('created_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
  },
  { name: 'BillingPlan', revision: false },
);

export const applicationBillingCatalogVersions = model(
  'archimancy_billing_catalog_versions',
  {
    id: field.text('id').primaryKey(),
    planId: field.text('plan_id').notNull(),
    version: field.integer('version').notNull(),
    state: applicationBillingCatalogVersionState('state').notNull(),
    currency: field.text('currency').notNull(),
    recommended: field.boolean('recommended').notNull().default(false),
    publishedAt: field.timestamp('published_at', {
      withTimezone: true,
      mode: 'string',
    }),
    retiredAt: field.timestamp('retired_at', {
      withTimezone: true,
      mode: 'string',
    }),
    createdAt: field.timestamp('created_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
    updatedAt: field.timestamp('updated_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('archimancy_billing_catalog_versions_number_uidx').on(
      table.planId,
      table.version,
    ),
    index('archimancy_billing_catalog_versions_state_idx').on(
      table.planId,
      table.state,
    ),
  ],
  { name: 'BillingCatalogVersion', revision: false },
);

export const applicationBillingCatalogPrices = model(
  'archimancy_billing_catalog_prices',
  {
    id: field.text('id').primaryKey(),
    catalogVersionId: field.text('catalog_version_id').notNull(),
    billingModel: applicationBillingModel('billing_model').notNull(),
    interval: field.text('interval'),
    unitAmountMicrounits: field.bigint('unit_amount_microunits', {
      mode: 'number',
    }).notNull(),
    includedQuantity: field.bigint('included_quantity', {
      mode: 'number',
    }),
    meterKey: field.text('meter_key'),
    provider: field.text('provider').notNull(),
    providerProductId: field.text('provider_product_id'),
    providerPriceId: field.text('provider_price_id'),
    lookupKey: field.text('lookup_key'),
    active: field.boolean('active').notNull().default(true),
    createdAt: field.timestamp('created_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
    updatedAt: field.timestamp('updated_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('archimancy_billing_catalog_prices_lookup_uidx').on(
      table.provider,
      table.lookupKey,
    ),
    index('archimancy_billing_catalog_prices_version_idx').on(
      table.catalogVersionId,
      table.active,
    ),
  ],
  { name: 'BillingCatalogPrice', revision: false },
);

export const applicationBillingCatalogEntitlements = model(
  'archimancy_billing_catalog_entitlements',
  {
    id: field.text('id').primaryKey(),
    catalogVersionId: field.text('catalog_version_id').notNull(),
    capability: field.text('capability').notNull(),
    enabled: field.boolean('enabled').notNull().default(true),
    quantityLimit: field.bigint('quantity_limit', { mode: 'number' }),
    constraints: field.jsonb('constraints').notNull(),
  },
  (table) => [
    uniqueIndex('archimancy_billing_catalog_entitlements_uidx').on(
      table.catalogVersionId,
      table.capability,
    ),
  ],
  { name: 'BillingCatalogEntitlement', revision: false },
);

export const applicationBillingMeters = model(
  'archimancy_billing_meters',
  {
    id: field.text('id').primaryKey(),
    key: field.text('key').notNull(),
    displayName: field.text('display_name').notNull(),
    aggregation: field.text('aggregation').notNull(),
    eventName: field.text('event_name').notNull(),
    provider: field.text('provider').notNull(),
    providerMeterId: field.text('provider_meter_id'),
    active: field.boolean('active').notNull().default(true),
  },
  (table) => [
    uniqueIndex('archimancy_billing_meters_key_uidx').on(table.key),
    uniqueIndex('archimancy_billing_meters_event_uidx').on(
      table.provider,
      table.eventName,
    ),
  ],
  { name: 'BillingMeter', revision: false },
);

export const applicationBillingCustomers = model(
  'archimancy_billing_customers',
  {
    id: field.text('id').primaryKey(),
    principalScope: field.text('principal_scope').notNull(),
    provider: field.text('provider').notNull(),
    providerCustomerId: field.text('provider_customer_id').notNull(),
    createdAt: field.timestamp('created_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
    updatedAt: field.timestamp('updated_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('archimancy_billing_customers_scope_uidx').on(
      table.principalScope,
      table.provider,
    ),
    uniqueIndex('archimancy_billing_customers_provider_uidx').on(
      table.provider,
      table.providerCustomerId,
    ),
  ],
  { name: 'BillingCustomer', access: 'required', revision: false },
);

export const applicationSubscriptions = model(
  'archimancy_subscriptions',
  {
    id: field.text('id').primaryKey(),
    principalScope: field.text('principal_scope').notNull(),
    planId: field.text('plan_id').notNull(),
    provider: field.text('provider').notNull(),
    providerCustomerId: field.text('provider_customer_id').notNull(),
    providerSubscriptionId: field.text('provider_subscription_id').notNull(),
    status: applicationSubscriptionState('status').notNull(),
    catalogVersionId: field.text('catalog_version_id'),
    cancelAtPeriodEnd: field.boolean('cancel_at_period_end').notNull().default(false),
    scheduledCatalogVersionId: field.text('scheduled_catalog_version_id'),
    scheduledChangeAt: field.timestamp('scheduled_change_at', {
      withTimezone: true,
      mode: 'string',
    }),
    periodStart: field.timestamp('period_start', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    periodEnd: field.timestamp('period_end', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    providerOccurredAt: field.timestamp('provider_occurred_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    generation: field.text('generation').notNull().default('1'),
    migrationVersion: field.text('migration_version'),
    effectClaimId: field.text('effect_claim_id'),
    effectClaimState: field.text('effect_claim_state'),
    effectClaimOwner: field.text('effect_claim_owner'),
    effectClaimEpoch: field.bigint('effect_claim_epoch', { mode: 'number' }).notNull().default(0),
    effectClaimLeaseExpiresAt: field.timestamp('effect_claim_lease_expires_at', {
      withTimezone: true,
      mode: 'string',
    }),
    revision: field.text('revision').notNull().default('1'),
    updatedAt: field.timestamp('updated_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('archimancy_subscriptions_scope_uidx').on(table.principalScope),
    uniqueIndex('archimancy_subscriptions_provider_uidx').on(
      table.provider,
      table.providerSubscriptionId,
    ),
    index('archimancy_subscriptions_status_idx').on(
      table.status,
      table.periodEnd,
    ),
  ],
  { name: 'Subscription', access: 'required', revision: 'revision' },
);

/** Durable provider-effect receipt keyed by the caller's stable logical intent. */
export const applicationBillingSubscriptionEffects = model(
  'archimancy_billing_subscription_effects',
  {
    id: field.text('id').primaryKey(),
    /** Null only for retained effects admitted before C742. */
    intentId: field.text('intent_id'),
    /** Null only for retained effects admitted before C742. */
    expectedRevision: field.text('expected_revision'),
    /** Null until the retained-effect migration marks the legacy identity contract. */
    identityVersion: field.text('identity_version'),
    subscriptionId: field.text('subscription_id').notNull(),
    principalScope: field.text('principal_scope').notNull(),
    provider: field.text('provider').notNull(),
    providerSubscriptionId: field.text('provider_subscription_id').notNull(),
    generation: field.text('generation').notNull(),
    operation: field.text('operation').notNull(),
    payloadDigest: field.text('payload_digest').notNull(),
    /** Canonical provider observation payload; nullable only for pre-C688 rows. */
    payload: field.jsonb('payload'),
    migrationVersion: field.text('migration_version'),
    claimOwner: field.text('claim_owner'),
    claimEpoch: field.bigint('claim_epoch', { mode: 'number' }).notNull().default(0),
    claimLeaseExpiresAt: field.timestamp('claim_lease_expires_at', { withTimezone: true, mode: 'string' }),
    state: applicationBillingSubscriptionEffectState('state').notNull().default('pending'),
    dispatchState: applicationBillingSubscriptionEffectDispatchState('dispatch_state').notNull().default('reserved'),
    dispatchStartedAt: field.timestamp('dispatch_started_at', { withTimezone: true, mode: 'string' }),
    providerOutcomeAt: field.timestamp('provider_outcome_at', { withTimezone: true, mode: 'string' }),
    providerReference: field.text('provider_reference'),
    effectiveAt: field.timestamp('effective_at', { withTimezone: true, mode: 'string' }),
    error: field.text('error'),
    resolution: field.text('resolution'),
    resolvedAt: field.timestamp('resolved_at', { withTimezone: true, mode: 'string' }),
    resolvedAuthorityId: field.text('resolved_authority_id'),
    createdAt: field.timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: field.timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    revision: field.text('revision').notNull().default('1'),
  },
  (table) => [
    uniqueIndex('archimancy_billing_subscription_effect_intent_uidx').on(table.intentId),
    index('archimancy_billing_subscription_effect_scope_idx').on(
      table.principalScope,
      table.provider,
      table.providerSubscriptionId,
    ),
  ],
  { name: 'SubscriptionEffect', access: 'required', revision: 'revision' },
);

/** Exact-effect migration is admitted only after this durable barrier is complete. */
export const applicationBillingMigrationCheckpoints = model(
  'archimancy_billing_migration_checkpoints',
  {
    id: field.text('id').primaryKey(),
    requiredVersion: field.text('required_version').notNull(),
    phase: field.text('phase').notNull(),
    subscriptionCursor: field.text('subscription_cursor'),
    effectCursor: field.text('effect_cursor'),
    completedAt: field.timestamp('completed_at', { withTimezone: true, mode: 'string' }),
    revision: field.text('revision').notNull().default('1'),
  },
  { name: 'BillingMigrationCheckpoint', access: 'global', revision: 'revision' },
);

/** Current gateway-issued authority for one exact point observation. */
export const applicationBillingObservationAuthorizations = model(
  'archimancy_billing_observation_authorizations',
  {
    id: field.text('id').primaryKey(),
    principalId: field.text('principal_id').notNull(),
    principalScope: field.text('principal_scope').notNull(),
    scope: field.text('scope').notNull(),
    authorizationVersion: field.text('authorization_version').notNull(),
    signature: field.text('signature').notNull(),
    expiresAt: field.timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
    effectId: field.text('effect_id').notNull(),
    subscriptionId: field.text('subscription_id').notNull(),
    provider: field.text('provider').notNull(),
    providerSubscriptionId: field.text('provider_subscription_id').notNull(),
    generation: field.text('generation').notNull(),
    active: field.boolean('active').notNull().default(true),
    revision: field.text('revision').notNull().default('1'),
  },
  (table) => [
    index('archimancy_billing_observation_authority_effect_idx').on(
      table.effectId,
      table.principalScope,
    ),
  ],
  { name: 'BillingObservationAuthorization', access: 'required', revision: 'revision' },
);

export const applicationBillingSubscriptionItems = model(
  'archimancy_billing_subscription_items',
  {
    id: field.text('id').primaryKey(),
    subscriptionId: field.text('subscription_id').notNull(),
    catalogPriceId: field.text('catalog_price_id'),
    providerSubscriptionItemId: field.text('provider_subscription_item_id'),
    providerPriceId: field.text('provider_price_id'),
    billingModel: applicationBillingModel('billing_model').notNull(),
    meterKey: field.text('meter_key'),
    quantity: field.bigint('quantity', { mode: 'number' }).notNull(),
    active: field.boolean('active').notNull().default(true),
    createdAt: field.timestamp('created_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
    updatedAt: field.timestamp('updated_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('archimancy_billing_subscription_items_provider_uidx').on(
      table.providerSubscriptionItemId,
    ),
    index('archimancy_billing_subscription_items_subscription_idx').on(
      table.subscriptionId,
      table.active,
    ),
  ],
  { name: 'BillingSubscriptionItem', revision: false },
);

export const applicationBillingUsageLedger = model(
  'archimancy_billing_usage_ledger',
  {
    id: field.text('id').primaryKey(),
    idempotencyKey: field.text('idempotency_key').notNull(),
    principalScope: field.text('principal_scope').notNull(),
    subscriptionItemId: field.text('subscription_item_id'),
    meterKey: field.text('meter_key').notNull(),
    quantity: field.bigint('quantity', { mode: 'number' }).notNull(),
    billableQuantity: field.bigint('billable_quantity', {
      mode: 'number',
    }).notNull(),
    occurredAt: field.timestamp('occurred_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    dimensions: field.jsonb('dimensions').notNull(),
    deliveryState: applicationBillingUsageDeliveryState(
      'delivery_state',
    ).notNull(),
    deliveryAttempts: field.integer('delivery_attempts').notNull().default(0),
    providerEventId: field.text('provider_event_id'),
    lastError: field.text('last_error'),
    nextAttemptAt: field.timestamp('next_attempt_at', {
      withTimezone: true,
      mode: 'string',
    }),
    createdAt: field.timestamp('created_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
    updatedAt: field.timestamp('updated_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('archimancy_billing_usage_ledger_idempotency_uidx').on(
      table.idempotencyKey,
    ),
    index('archimancy_billing_usage_ledger_delivery_idx').on(
      table.deliveryState,
      table.nextAttemptAt,
    ),
    index('archimancy_billing_usage_ledger_scope_time_idx').on(
      table.principalScope,
      table.occurredAt,
    ),
  ],
  { name: 'BillingUsageLedgerEntry', access: 'required', revision: false },
);

export const applicationPaymentEvents = model(
  'archimancy_payment_events',
  {
    id: field.text('id').primaryKey(),
    provider: field.text('provider').notNull(),
    providerEventId: field.text('provider_event_id').notNull(),
    principalScope: field.text('principal_scope').notNull(),
    providerSubscriptionId: field.text('provider_subscription_id').notNull(),
    type: field.text('type').notNull(),
    occurredAt: field.timestamp('occurred_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    payload: field.jsonb('payload').notNull(),
    receivedAt: field.timestamp('received_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('archimancy_payment_events_provider_uidx').on(
      table.provider,
      table.providerEventId,
    ),
    index('archimancy_payment_events_scope_time_idx').on(
      table.principalScope,
      table.occurredAt,
    ),
  ],
  { name: 'PaymentEvent', access: 'required', revision: false },
);

export const applicationBillingSchema = Object.freeze({
  applicationBillingPlans,
  applicationBillingCatalogVersions,
  applicationBillingCatalogPrices,
  applicationBillingCatalogEntitlements,
  applicationBillingMeters,
  applicationBillingCustomers,
  applicationSubscriptions,
  applicationBillingSubscriptionEffects,
  applicationBillingMigrationCheckpoints,
  applicationBillingObservationAuthorizations,
  applicationBillingSubscriptionItems,
  applicationBillingUsageLedger,
  applicationPaymentEvents,
});
