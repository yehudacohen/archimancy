// typecast-file-boundary: Billing validates dynamic managed-model and provider records before restoring its typed public contracts.
import { createHash, randomUUID } from 'node:crypto';
import type {
  ApplicationRelationalModel,
  KubernetesApplicationBuilder,
} from '@archimancy/archimancy';
import {
  applicationProviderPrivateRuntimeFor,
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
  module,
  privateProviderOperation,
} from '@archimancy/archimancy';
import {
  atomicApplicationNativeModelEdit,
  bindApplicationCallableDependencies,
  bindApplicationProviderDependencies,
  bindApplicationProviderOperation,
} from '@archimancy/archimancy/provider-extension-runtime';
import { resolveActiveApplicationProviderOperation } from '@archimancy/archimancy/provider-telemetry-runtime';
import type { AnyPgTable } from 'drizzle-orm/pg-core';
import { applicationPaymentProviderRuntime } from './runtime-contract.js';
import {
  applicationBillingCatalogEntitlements,
  applicationBillingCatalogPrices,
  applicationBillingCatalogVersions,
  applicationBillingCustomers,
  applicationBillingMeters,
  applicationBillingMigrationCheckpoints,
  applicationBillingObservationAuthorizations,
  applicationBillingPlans,
  applicationBillingSchema,
  applicationBillingSubscriptionEffects,
  applicationBillingSubscriptionItems,
  applicationBillingUsageLedger,
  applicationPaymentEvents,
  applicationSubscriptions,
} from './schema.js';

import type { BillingCatalogSyncAction, BillingCatalogSyncInput, BillingCheckoutPromotion, BillingPlanDefinition } from './plan-catalog.js';
import {
  type DisabledPaymentProviderOptions,
  type DisabledPaymentWebhookErrorSpec,
  disabledPaymentProvider,
  disabledPayments,
  normalizeDisabledPaymentWebhookErrorSpec,
} from './disabled-payments.js';
import { type LocalPaymentProviderOptions, LocalPayments } from './local-payments.js';
import {
  type BillingSelfServiceCheckoutOptions,
  type BillingSelfServicePortalOptions,
  type BillingSelfServiceSummary,
  type ReadBillingSelfServiceSummaryOptions,
  billingRelevantQuotaVersionIds,
  openBillingSelfServicePortal,
  projectBillingSelfServiceSummary,
  startBillingSelfServiceCheckout,
  withPaymentReturnOrigin,
} from './self-service.js';
export {
  billingCatalogPromotions, billingCatalogRecurringPrices, billingPlanCheckoutItems, billingPlanCheckoutPromotion, billingPlanQuota,
  billingPlanUpgrade, billingPromotionWindowOpen, defineBillingPlanCatalog, effectiveBillingPlan, parseBillingPlanPromotion,
  type BillingCatalogRecurringPrice, type BillingCatalogSyncAction, type BillingCatalogSyncInput, type BillingCheckoutPromotion,
  type BillingPlanCatalog, type BillingPlanDefinition, type BillingPlanInterval, type BillingPlanPrice, type BillingPlanPromotion,
} from './plan-catalog.js';
export {
  applyBillingCatalogEntitlementOverrides,
  billingPlanQuotaVersionId,
  billingRelevantQuotaVersionIds,
  openBillingSelfServicePortal,
  projectBillingSelfServiceSummary,
  readBillingPublicCatalog,
  readBillingSelfServiceSummary,
  resolveBillingReturnPath,
  resolveBillingReturnUrl,
  startBillingSelfServiceCheckout,
  withPaymentReturnOrigin,
  type BillingCatalogEntitlementOverrideRow,
  type BillingPublicCatalogPlan,
  type BillingQuotaVersionResolver,
  type BillingReturnPathOptions,
  type BillingReturnUrlOptions,
  type BillingSelfServiceCheckoutOptions,
  type BillingSelfServiceCheckoutRequest,
  type BillingSelfServiceDatabaseClient,
  type BillingSelfServiceOperations,
  type BillingSelfServicePortalOptions,
  type BillingSelfServicePortalRequest,
  type BillingSelfServiceQuotaUsage,
  type BillingSelfServiceRedirectResult,
  type BillingSelfServiceSubscription,
  type BillingSelfServiceSubscriptionRecord,
  type BillingSelfServiceSummary,
  type BillingSelfServiceUpgrade,
  type ProjectBillingSelfServiceSummaryInput,
  type ReadBillingPublicCatalogOptions,
  type ReadBillingSelfServiceSummaryOptions,
} from './self-service.js';

export const BILLING_EXACT_MIGRATION_ID = 'billing-exact-effects';
export const BILLING_EXACT_MIGRATION_VERSION = 'c742-v3';
export const BILLING_EXACT_INTENT_IDENTITY_VERSION = 'intent-v1';
export const BILLING_RETAINED_EFFECT_IDENTITY_VERSION = 'legacy-target-payload-v1';
export const BILLING_OBSERVATION_SCOPE = 'billing.subscription-effect.observe';
const BILLING_EFFECT_CLAIM_LEASE_MS = 30_000;
const BILLING_PROVIDER_EFFECT_NOT_FOUND = 'billing-provider-effect-not-found';

export interface BillingEffectClaim {
  readonly effectId: string;
  readonly owner: string;
  readonly epoch: number;
  readonly leaseExpiresAt: string;
  readonly recovering: boolean;
}

/** Exact owner and epoch fencing prevents stale cleanup from erasing a successor. */
export function billingEffectClaimMatches(
  value: Readonly<Record<string, unknown>>,
  claim: Pick<BillingEffectClaim, 'effectId' | 'owner' | 'epoch'>,
): boolean {
  return String(Reflect.get(value, 'effectClaimId') ?? Reflect.get(value, 'id') ?? '') === claim.effectId
    && String(Reflect.get(value, 'effectClaimOwner') ?? Reflect.get(value, 'claimOwner') ?? '') === claim.owner
    && Number(Reflect.get(value, 'effectClaimEpoch') ?? Reflect.get(value, 'claimEpoch') ?? 0) === claim.epoch;
}

/** Exact operations fail closed until the retained row set crossed the barrier. */
export function assertBillingExactMigrationBarrier(
  checkpoint: Readonly<Record<string, unknown>> | undefined,
  subscription: Readonly<Record<string, unknown>>,
  effect?: Readonly<Record<string, unknown>>,
): void {
  if (checkpoint?.requiredVersion !== BILLING_EXACT_MIGRATION_VERSION || checkpoint.phase !== 'complete') {
    throw new Error(`Billing exact effect admission requires completed migration ${BILLING_EXACT_MIGRATION_VERSION}.`);
  }
  if (subscription.migrationVersion !== BILLING_EXACT_MIGRATION_VERSION) {
    throw new Error('Billing exact effect admission rejected an unmigrated retained subscription.');
  }
  if (effect && effect.migrationVersion !== BILLING_EXACT_MIGRATION_VERSION) {
    throw new Error('Billing exact effect admission rejected an unmigrated retained effect.');
  }
}

export * from './contracts.js';
export * from './schema.js';

export type PaymentMode = 'simulated' | 'live' | 'test';
export type BillingChangeTiming = 'immediate' | 'periodEnd';
export type BillingProrationBehavior =
  | 'alwaysInvoice'
  | 'createProrations'
  | 'none';

export interface BillingProviderCapabilities {
  readonly checkout: boolean;
  readonly portal: boolean;
  readonly subscriptionChanges: boolean;
  readonly scheduledChanges: boolean;
  readonly meteredUsage: boolean;
}

export interface PaymentCheckoutInput {
  readonly principalScope: string;
  readonly plan: string;
  /** Catalog-resolved prices and quantities supplied by the admitted server. */
  readonly items?: readonly { readonly price: string; readonly quantity: number }[];
  /** Offer selected from admitted plan metadata by the server. */
  readonly promotion?: BillingCheckoutPromotion;
  /** Runtime provider promotion code ID applied directly to Checkout (`discounts[0][promotion_code]`). Mutually exclusive with `promotion` and `allowPromotionCodes`. */
  readonly promotionCodeId?: string;
  /** When true, lets customers enter an active promotion code directly at Checkout. Mutually exclusive with `promotion` and `promotionCodeId`. */
  readonly allowPromotionCodes?: boolean;
  readonly returnTo: string;
  readonly idempotencyKey: string;
  /** Existing canonical provider mapping, supplied only by the billing module. */
  readonly providerCustomerId?: string;
}

export interface PaymentCheckout {
  readonly provider: string;
  /**
   * Checkout providers may not allocate a customer until the hosted checkout
   * completes. The authenticated webhook establishes that durable mapping.
   */
  readonly providerCustomerId?: string;
  readonly providerCheckoutId: string;
  readonly url: string;
  readonly mode: PaymentMode;
  readonly expiresAt?: string;
}

export interface PaymentPortalInput {
  readonly principalScope: string;
  readonly providerCustomerId: string;
  readonly returnTo: string;
  readonly idempotencyKey: string;
}

export interface PaymentPortal {
  readonly provider: string;
  readonly url: string;
  readonly mode: PaymentMode;
}

export interface SubscriptionChangeItem {
  readonly subscriptionItemId?: string;
  readonly price: string;
  readonly quantity?: number;
}

export interface SubscriptionChangeInput {
  readonly principalScope: string;
  readonly providerSubscriptionId: string;
  readonly items: readonly SubscriptionChangeItem[];
  readonly timing: BillingChangeTiming;
  readonly proration?: BillingProrationBehavior;
  readonly idempotencyKey: string;
}

export interface SubscriptionChangePreview {
  readonly provider: string;
  readonly currency: string;
  readonly amountDueMicrounits: number;
  readonly totalMicrounits: number;
  readonly effectiveAt: string;
  readonly lines: readonly {
    readonly description: string;
    readonly amountMicrounits: number;
  }[];
}

export interface SubscriptionChangeResult {
  readonly provider: string;
  readonly providerSubscriptionId: string;
  readonly state: 'applied' | 'scheduled';
  readonly effectiveAt: string;
}

export interface SubscriptionCancellationInput {
  readonly principalScope: string;
  readonly providerSubscriptionId: string;
  readonly timing: BillingChangeTiming;
  readonly idempotencyKey: string;
}

export interface SubscriptionCancellationResult {
  readonly provider: string;
  readonly providerSubscriptionId: string;
  readonly cancelled: boolean;
  readonly effectiveAt: string;
}

/** Provider point-observation is keyed by the original idempotency key. */
export interface SubscriptionEffectProviderObservation {
  readonly state: 'applied' | 'denied' | 'failed' | 'unknown' | 'not_found';
  readonly providerReference?: string;
  readonly effectiveAt?: string;
  readonly error?: string;
}

/** Mandatory exact-dispatch result; supported adapters never throw across this boundary. */
export type BillingProviderDispatchResult<TResult> =
  | { readonly providerCallEntered: false; readonly error: string }
  | { readonly providerCallEntered: true; readonly outcome: 'applied'; readonly result: TResult }
  | { readonly providerCallEntered: true; readonly outcome: 'unknown'; readonly error: string };

export interface BillingSubscriptionEffectObservationAuthorization {
  readonly authorityId: string;
  readonly principalId: string;
  readonly principalScope: string;
  readonly scope: typeof BILLING_OBSERVATION_SCOPE;
  readonly authorizationVersion: string;
  readonly expiresAt: string;
  readonly signature: string;
  readonly effectId: string;
  readonly target: BillingSubscriptionTarget;
}

export type BillingCouponDuration = 'once' | 'repeating' | 'forever';

export interface BillingCouponCreateInput {
  readonly id?: string;
  readonly name?: string;
  readonly duration: BillingCouponDuration;
  readonly durationInMonths?: number;
  readonly percentOff?: number;
  readonly amountOff?: number;
  readonly currency?: string;
  readonly maxRedemptions?: number;
  readonly redeemBy?: string;
  readonly appliesToProducts?: readonly string[];
  readonly metadata?: Readonly<Record<string, string>>;
  readonly idempotencyKey?: string;
}

export interface BillingCoupon {
  readonly provider: string;
  readonly id: string;
  readonly name?: string;
  readonly duration: BillingCouponDuration;
  readonly durationInMonths?: number;
  readonly percentOff?: number;
  readonly amountOff?: number;
  readonly currency?: string;
  readonly maxRedemptions?: number;
  readonly timesRedeemed: number;
  readonly redeemBy?: string;
  readonly valid: boolean;
  readonly livemode: boolean;
  readonly metadata: Readonly<Record<string, string>>;
}

export interface BillingPromotionCodeCreateInput {
  readonly couponId: string;
  readonly code: string;
  readonly active?: boolean;
  readonly maxRedemptions?: number;
  readonly expiresAt?: string;
  readonly firstTimeTransaction?: boolean;
  readonly minimumAmount?: number;
  readonly minimumAmountCurrency?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly idempotencyKey?: string;
}

export interface BillingPromotionCodeUpdateInput {
  readonly promotionCodeId: string;
  readonly active?: boolean;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly idempotencyKey?: string;
}

export interface BillingPromotionCodeListInput {
  readonly code?: string;
  readonly couponId?: string;
  readonly active?: boolean;
  readonly limit?: number;
}

export interface BillingPromotionCode {
  readonly provider: string;
  readonly id: string;
  readonly code: string;
  readonly couponId: string;
  readonly active: boolean;
  readonly timesRedeemed: number;
  readonly maxRedemptions?: number;
  readonly expiresAt?: string;
  readonly firstTimeTransaction?: boolean;
  readonly minimumAmount?: number;
  readonly minimumAmountCurrency?: string;
  readonly livemode: boolean;
  readonly metadata: Readonly<Record<string, string>>;
}

export interface BillingUsageReportInput {
  readonly principalScope: string;
  readonly providerCustomerId: string;
  readonly subscriptionItemId?: string;
  readonly meter: string;
  readonly quantity: number;
  readonly occurredAt: string;
  readonly idempotencyKey: string;
  readonly dimensions?: Readonly<Record<string, string>>;
}

export interface BillingUsageReport {
  readonly provider: string;
  readonly providerEventId: string;
  readonly idempotencyKey: string;
  readonly acceptedAt: string;
}

/**
 * Application-facing billing intents. Provider identifiers are deliberately
 * absent: the billing module resolves them from canonical tenant-scoped rows.
 */
export type BillingCheckoutInput = Omit<
  PaymentCheckoutInput,
  'providerCustomerId'
>;
export type BillingPortalInput = Omit<
  PaymentPortalInput,
  'providerCustomerId'
>;
export interface BillingSubscriptionChangeInput {
  readonly principalScope: string;
  readonly plan: string;
  readonly timing: BillingChangeTiming;
  readonly proration?: BillingProrationBehavior;
  readonly idempotencyKey: string;
}

export interface BillingSubscriptionTarget {
  readonly subscriptionId: string;
  readonly principalScope: string;
  readonly provider: string;
  readonly providerSubscriptionId: string;
  readonly generation: string;
}

export interface BillingSubscriptionExactChangeInput {
  /** Stable identity of the logical intent across delivery, restart, and lost acknowledgement. */
  readonly intentId: string;
  /** Authoritative subscription row revision captured with the exact target. */
  readonly expectedRevision: string;
  readonly target: BillingSubscriptionTarget;
  readonly plan: string;
  readonly timing: BillingChangeTiming;
  readonly proration?: BillingProrationBehavior;
}

export interface BillingSubscriptionExactCancellationInput {
  /** Stable identity of the logical intent across delivery, restart, and lost acknowledgement. */
  readonly intentId: string;
  /** Authoritative subscription row revision captured with the exact target. */
  readonly expectedRevision: string;
  readonly target: BillingSubscriptionTarget;
  readonly timing: BillingChangeTiming;
}

export type BillingSubscriptionEffectOperation = 'change' | 'cancel';
export type BillingSubscriptionEffectState = 'pending' | 'unknown' | 'applied' | 'denied' | 'conflict' | 'failed';
export type BillingSubscriptionEffectDispatchState = 'reserved' | 'dispatch_started' | 'provider_outcome';
export type BillingSubscriptionEffectResolution = 'authorized_no_replay';

export type BillingSubscriptionEffectReauthorization = BillingSubscriptionEffectObservationAuthorization;

export interface BillingSubscriptionEffectObservation {
  readonly effectId: string;
  /** Absent only on retained effects admitted before intent identity was available. */
  readonly intentId?: string;
  /** Absent only on retained effects admitted before revision admission was available. */
  readonly expectedRevision?: string;
  readonly operation: BillingSubscriptionEffectOperation;
  readonly state: BillingSubscriptionEffectState;
  readonly dispatchState: BillingSubscriptionEffectDispatchState;
  readonly target: BillingSubscriptionTarget;
  readonly providerReference?: string;
  readonly effectiveAt?: string;
  readonly error?: string;
  readonly resolution?: BillingSubscriptionEffectResolution;
  readonly resolvedAt?: string;
  readonly resolvedAuthorityId?: string;
}

export interface BillingSubscriptionEffectUnknownResolutionInput {
  readonly effectId: string;
  readonly target: BillingSubscriptionTarget;
  readonly reauthorization: BillingSubscriptionEffectReauthorization;
  readonly reason: string;
}

/**
 * Legacy pre-C742 identity. Retained effects keep this ID and remain observable;
 * new exact requests use billingSubscriptionIntentEffectIdentity instead.
 */
export function billingSubscriptionEffectIdentity(
  target: BillingSubscriptionTarget,
  operation: BillingSubscriptionEffectOperation,
  payload: Readonly<Record<string, unknown>>,
): string {
  const canonical = JSON.stringify({ operation, payload: canonicalBillingValue(payload), target });
  return `billing-effect-${createHash('sha256').update(canonical).digest('hex')}`;
}

/** Stable provider-effect identity for one caller-owned logical intent. */
export function billingSubscriptionIntentEffectIdentity(intentId: string): string {
  if (!intentId.trim()) throw new Error('Billing subscription intent identity must not be empty.');
  const canonical = JSON.stringify({ intentId });
  return `billing-effect-${createHash('sha256').update(canonical).digest('hex')}`;
}

/** Canonical operation/payload digest bound independently from logical intent identity. */
export function billingSubscriptionEffectPayloadDigest(
  operation: BillingSubscriptionEffectOperation,
  payload: Readonly<Record<string, unknown>>,
): string {
  const canonical = JSON.stringify({ operation, payload: canonicalBillingValue(payload) });
  return createHash('sha256').update(canonical).digest('hex');
}

/** Fails before provider admission when the row no longer matches the captured target. */
export function assertBillingSubscriptionTarget(
  expected: BillingSubscriptionTarget,
  actual: Readonly<Record<string, unknown>> | undefined,
): asserts actual is Readonly<Record<string, unknown>> {
  if (!actual) throw new Error('Billing subscription target does not exist.');
  for (const field of ['subscriptionId', 'principalScope', 'provider', 'providerSubscriptionId', 'generation'] as const) {
    if (String(Reflect.get(actual, field) ?? '') !== expected[field]) {
      throw new Error(`Billing subscription target ${field} is stale or mismatched.`);
    }
  }
}

/** Fails atomically when a new logical intent targets any revision but the captured one. */
export function assertBillingSubscriptionRevision(
  expectedRevision: string,
  actual: Readonly<Record<string, unknown>> | undefined,
): asserts actual is Readonly<Record<string, unknown>> {
  if (!expectedRevision.trim()) throw new Error('Billing subscription expected revision must not be empty.');
  if (!actual || String(Reflect.get(actual, 'revision') ?? '') !== expectedRevision) {
    throw new Error('Billing subscription expected revision is stale or mismatched.');
  }
}

/** Retained-row migration and provider-identity replacement generation rule. */
export function billingSubscriptionGeneration(
  current: unknown,
  providerIdentityChanged = false,
): string {
  const parsed = Number.parseInt(String(current ?? '1'), 10);
  const base = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
  return String(providerIdentityChanged ? base + 1 : base);
}

export interface BillingRetainedRowMigrationModel {
  page(input: { readonly afterId?: string; readonly limit: number }): Promise<readonly { readonly value: Readonly<Record<string, unknown>> }[]>;
  edit(
    id: string,
    patch: Readonly<Record<string, unknown>>,
    guard?: { readonly claimAbsent: true },
  ): Promise<boolean>;
}

export interface BillingRetainedMigrationCheckpoint {
  readonly requiredVersion: string;
  readonly phase: 'subscriptions' | 'effects' | 'complete';
  readonly subscriptionCursor?: string;
  readonly effectCursor?: string;
}

export interface BillingRetainedMigrationStore {
  readonly subscriptions: BillingRetainedRowMigrationModel;
  readonly effects: BillingRetainedRowMigrationModel;
  readCheckpoint(): Promise<BillingRetainedMigrationCheckpoint | undefined>;
  compareAndSetCheckpoint(
    expected: BillingRetainedMigrationCheckpoint | undefined,
    next: BillingRetainedMigrationCheckpoint,
  ): Promise<boolean>;
}

/** Resumable, fenced forward migration. Exact admission remains closed until complete. */
export async function migrateBillingRetainedRows(input: {
  readonly store: BillingRetainedMigrationStore;
  readonly pageSize?: number;
}): Promise<{ readonly subscriptionsBackfilled: number; readonly effectsBackfilled: number; readonly effectsCompatibilityMarked: number; readonly effectsRetired: number; readonly pages: number; readonly deferred: number; readonly complete: boolean }> {
  const pageSize = input.pageSize ?? 1_000;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 10_000) {
    throw new Error('Billing retained migration pageSize must be between 1 and 10,000.');
  }
  let subscriptionsBackfilled = 0;
  let effectsBackfilled = 0;
  let effectsCompatibilityMarked = 0;
  const effectsRetired = 0;
  let pages = 0;
  let deferred = 0;
  for (;;) {
    const checkpoint = await input.store.readCheckpoint();
    if (checkpoint?.requiredVersion === BILLING_EXACT_MIGRATION_VERSION && checkpoint.phase === 'complete') break;
    const current = checkpoint?.requiredVersion === BILLING_EXACT_MIGRATION_VERSION
      ? checkpoint
      : { requiredVersion: BILLING_EXACT_MIGRATION_VERSION, phase: 'subscriptions' as const };
    const model = current.phase === 'subscriptions' ? input.store.subscriptions : input.store.effects;
    const afterId = current.phase === 'subscriptions' ? current.subscriptionCursor : current.effectCursor;
    const page = [...await model.page({ ...(afterId ? { afterId } : {}), limit: pageSize })]
      .sort((left, right) => String(Reflect.get(left.value, 'id')).localeCompare(String(Reflect.get(right.value, 'id'))));
    pages += 1;
    let lastMigratedId: string | undefined;
    for (const row of page) {
      const id = String(Reflect.get(row.value, 'id'));
      if (current.phase === 'subscriptions') {
        if (Reflect.get(row.value, 'effectClaimId')) {
          deferred += 1;
          break;
        }
        const generation = Reflect.get(row.value, 'generation');
        const patch: Record<string, unknown> = { migrationVersion: BILLING_EXACT_MIGRATION_VERSION };
        const backfillsGeneration = typeof generation !== 'string' || !generation.length;
        if (backfillsGeneration) {
          patch.generation = '1';
        }
        if (!await model.edit(id, patch, { claimAbsent: true })) {
          deferred += 1;
          break;
        }
        if (backfillsGeneration) subscriptionsBackfilled += 1;
      } else {
        const generation = Reflect.get(row.value, 'generation');
        const patch: Record<string, unknown> = { migrationVersion: BILLING_EXACT_MIGRATION_VERSION };
        if (typeof generation !== 'string' || !generation.length) {
          patch.generation = '1';
          effectsBackfilled += 1;
        }
        if (typeof Reflect.get(row.value, 'identityVersion') !== 'string') {
          patch.identityVersion = BILLING_RETAINED_EFFECT_IDENTITY_VERSION;
          effectsCompatibilityMarked += 1;
        }
        await model.edit(id, patch);
      }
      lastMigratedId = id;
    }
    if (deferred > 0) {
      const paused: BillingRetainedMigrationCheckpoint = current.phase === 'subscriptions'
        ? { ...current, ...(lastMigratedId ? { subscriptionCursor: lastMigratedId } : {}) }
        : { ...current, ...(lastMigratedId ? { effectCursor: lastMigratedId } : {}) };
      if (JSON.stringify(checkpoint) !== JSON.stringify(paused)) {
        await input.store.compareAndSetCheckpoint(checkpoint, paused);
      }
      return { subscriptionsBackfilled, effectsBackfilled, effectsCompatibilityMarked, effectsRetired, pages, deferred, complete: false };
    }
    const last = page.at(-1);
    const lastId = last ? String(Reflect.get(last.value, 'id')) : undefined;
    const next: BillingRetainedMigrationCheckpoint = current.phase === 'subscriptions'
      ? (page.length < pageSize
          ? { requiredVersion: BILLING_EXACT_MIGRATION_VERSION, phase: 'effects' }
          : { ...current, ...(lastId ? { subscriptionCursor: lastId } : {}) })
      : (page.length < pageSize
          ? { requiredVersion: BILLING_EXACT_MIGRATION_VERSION, phase: 'complete' }
          : { ...current, ...(lastId ? { effectCursor: lastId } : {}) });
    if (!await input.store.compareAndSetCheckpoint(checkpoint, next)) continue;
  }
  return { subscriptionsBackfilled, effectsBackfilled, effectsCompatibilityMarked, effectsRetired, pages, deferred, complete: true };
}

export interface BillingExactDurableRecord {
  readonly value: Readonly<Record<string, unknown>>;
}

/** One database transaction with the Subscription row locked as its authority. */
export interface BillingExactAtomicTransaction {
  readonly subscription: BillingExactDurableRecord | undefined;
  getEffect(effectId: string): Promise<BillingExactDurableRecord | undefined>;
  createEffect(value: Readonly<Record<string, unknown>>): Promise<BillingExactDurableRecord>;
  getMigrationCheckpoint(): Promise<BillingExactDurableRecord | undefined>;
  getObservationAuthorization(authorityId: string): Promise<BillingExactDurableRecord | undefined>;
  updateSubscription(patch: Readonly<Record<string, unknown>>): Promise<void>;
  updateEffect(effectId: string, patch: Readonly<Record<string, unknown>>): Promise<void>;
}

/** Durable repository consumed by the shipped exact Billing coordinator. */
export interface BillingExactDurableStore {
  atomic<TResult>(
    subscriptionId: string,
    handler: (transaction: BillingExactAtomicTransaction) => TResult | Promise<TResult>,
  ): Promise<TResult>;
  getSubscription(subscriptionId: string): Promise<BillingExactDurableRecord | undefined>;
  getEffect(effectId: string): Promise<BillingExactDurableRecord | undefined>;
  getObservationAuthorization(authorityId: string): Promise<BillingExactDurableRecord | undefined>;
}

export interface BillingExactCoordinator {
  change(input: BillingSubscriptionExactChangeInput): Promise<BillingSubscriptionEffectObservation>;
  cancel(input: BillingSubscriptionExactCancellationInput): Promise<BillingSubscriptionEffectObservation>;
  observe(input: { readonly effectId: string; readonly target: BillingSubscriptionTarget; readonly reauthorization: BillingSubscriptionEffectReauthorization }): Promise<BillingSubscriptionEffectObservation>;
  resolveUnknown(input: BillingSubscriptionEffectUnknownResolutionInput): Promise<BillingSubscriptionEffectObservation>;
  replaceFromProvider(event: PaymentProviderEvent, observedRevision?: string, localSubscriptionId?: string): Promise<'missing' | 'stale' | 'updated'>;
}

/**
 * Production exact-effect state machine. Every durable transition is routed
 * through BillingExactDurableStore.atomic; provider I/O occurs only between
 * those transaction calls.
 */
export function createBillingExactCoordinator(input: {
  readonly store: BillingExactDurableStore;
  readonly payments: ApplicationPaymentProvider;
  readonly now?: () => Date;
  readonly owner?: () => string;
}): BillingExactCoordinator {
  const now = input.now ?? (() => new Date());
  const owner = input.owner ?? randomUUID;

  const acquire = async (
    target: BillingSubscriptionTarget,
    intentId: string,
    expectedRevision: string,
    effectId: string,
    operation: BillingSubscriptionEffectOperation,
    payloadDigest: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly claim?: BillingEffectClaim; readonly observation: BillingSubscriptionEffectObservation }> => input.store.atomic(target.subscriptionId, async transaction => {
    const checkpoint = await transaction.getMigrationCheckpoint();
    let effect = await transaction.getEffect(effectId);
    if (!effect) {
      assertBillingSubscriptionTarget(target, transaction.subscription?.value);
      assertBillingSubscriptionRevision(expectedRevision, transaction.subscription.value);
      assertBillingExactMigrationBarrier(checkpoint?.value, transaction.subscription.value);
      effect = await transaction.createEffect({
        id: effectId,
        intentId,
        expectedRevision,
        identityVersion: BILLING_EXACT_INTENT_IDENTITY_VERSION,
        subscriptionId: target.subscriptionId,
        principalScope: target.principalScope,
        provider: target.provider,
        providerSubscriptionId: target.providerSubscriptionId,
        generation: target.generation,
        operation,
        payloadDigest,
        payload,
        migrationVersion: BILLING_EXACT_MIGRATION_VERSION,
        state: 'pending',
        dispatchState: 'reserved',
      });
    } else {
      if (!transaction.subscription) throw new Error('Billing subscription target does not exist.');
      assertBillingExactMigrationBarrier(checkpoint?.value, transaction.subscription.value, effect.value);
      assertBillingSubscriptionEffectIntent(target, intentId, expectedRevision, effect.value, payloadDigest, operation);
      const observation = billingSubscriptionEffectObservation(effect.value);
      if (observation.resolution === 'authorized_no_replay'
        || (observation.state !== 'pending' && observation.state !== 'unknown')) {
        return { observation };
      }
      assertBillingSubscriptionTarget(target, transaction.subscription.value);
    }
    assertBillingExactMigrationBarrier(checkpoint?.value, transaction.subscription.value, effect.value);
    assertBillingSubscriptionEffectIntent(target, intentId, expectedRevision, effect.value, payloadDigest, operation);
    const observation = billingSubscriptionEffectObservation(effect.value);
    if (observation.resolution === 'authorized_no_replay'
      || (observation.state !== 'pending' && observation.state !== 'unknown')) {
      return { observation };
    }
    const activeClaimId = String(Reflect.get(transaction.subscription.value, 'effectClaimId') ?? '');
    const activeLease = Date.parse(String(Reflect.get(transaction.subscription.value, 'effectClaimLeaseExpiresAt') ?? ''));
    const instant = now();
    if (activeClaimId && activeClaimId !== effectId) {
      throw new Error(`Billing subscription ${target.subscriptionId} is fenced by effect ${activeClaimId}; reconcile it before replacement or another effect.`);
    }
    if (activeClaimId === effectId && Number.isFinite(activeLease) && activeLease > instant.getTime()) {
      return { observation };
    }
    const claimOwner = owner();
    const epoch = Number(Reflect.get(transaction.subscription.value, 'effectClaimEpoch') ?? 0) + 1;
    const leaseExpiresAt = new Date(instant.getTime() + BILLING_EFFECT_CLAIM_LEASE_MS).toISOString();
    await transaction.updateEffect(effectId, { claimOwner, claimEpoch: epoch, claimLeaseExpiresAt: leaseExpiresAt });
    await transaction.updateSubscription({
      effectClaimId: effectId,
      effectClaimState: 'reserved',
      effectClaimOwner: claimOwner,
      effectClaimEpoch: epoch,
      effectClaimLeaseExpiresAt: leaseExpiresAt,
    });
    return {
      claim: {
        effectId,
        owner: claimOwner,
        epoch,
        leaseExpiresAt,
        recovering: Boolean(activeClaimId) || Number(Reflect.get(effect.value, 'claimEpoch') ?? 0) > 0,
      },
      observation,
    };
  });

  const updateClaimed = async (
    target: BillingSubscriptionTarget,
    claim: BillingEffectClaim,
    patch: Readonly<Record<string, unknown>>,
    release: boolean,
  ): Promise<boolean> => input.store.atomic(target.subscriptionId, async transaction => {
    assertBillingSubscriptionTarget(target, transaction.subscription?.value);
    const effect = await transaction.getEffect(claim.effectId);
    if (!effect
      || !billingEffectClaimMatches(transaction.subscription.value, claim)
      || !billingEffectClaimMatches(effect.value, claim)) return false;
    await transaction.updateEffect(claim.effectId, patch);
    if (release) {
      await transaction.updateSubscription({
        effectClaimId: null,
        effectClaimState: null,
        effectClaimOwner: null,
        effectClaimLeaseExpiresAt: null,
      });
    }
    return true;
  });

  const reconcile = async (
    effect: BillingExactDurableRecord,
    target: BillingSubscriptionTarget,
    allowNotFound: boolean,
    claim?: BillingEffectClaim,
  ): Promise<BillingSubscriptionEffectObservation> => {
    const current = billingSubscriptionEffectObservation(effect.value);
    if (current.state !== 'pending' && current.state !== 'unknown') return current;
    const operation = current.operation === 'change' ? 'observeSubscriptionChange' : 'observeSubscriptionCancellation';
    const observer = Reflect.get(input.payments, operation);
    if (typeof observer !== 'function') return current;
    const storedPayload = Reflect.get(effect.value, 'payload');
    if (!storedPayload || typeof storedPayload !== 'object') return current;
    const canonicalPayload = storedPayload as Readonly<Record<string, unknown>>;
    let providerObservation: SubscriptionEffectProviderObservation;
    try {
      providerObservation = await (observer as (value: unknown) => Promise<SubscriptionEffectProviderObservation>)({
        principalScope: target.principalScope,
        providerSubscriptionId: target.providerSubscriptionId,
        ...(current.operation === 'change'
          ? {
              items: [{ price: String(Reflect.get(canonicalPayload, 'plan') ?? '') }],
              timing: Reflect.get(canonicalPayload, 'timing'),
              ...(Reflect.get(canonicalPayload, 'proration') ? { proration: Reflect.get(canonicalPayload, 'proration') } : {}),
            }
          : { timing: Reflect.get(canonicalPayload, 'timing') }),
        idempotencyKey: current.effectId,
      });
    } catch (error) {
      if (claim) {
        await updateClaimed(target, claim, { error: `retryable observation transport failure: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500) }, false);
      }
      return (await input.store.getEffect(current.effectId))
        ? billingSubscriptionEffectObservation((await input.store.getEffect(current.effectId))?.value ?? effect.value)
        : current;
    }
    if (!providerObservation || typeof providerObservation !== 'object'
      || !['applied', 'denied', 'failed', 'unknown', 'not_found'].includes(providerObservation.state)) return current;
    if (providerObservation.state === 'unknown' || providerObservation.state === 'not_found') {
      return providerObservation.state === 'not_found' && allowNotFound && current.dispatchState === 'reserved'
        ? { ...current, error: BILLING_PROVIDER_EFFECT_NOT_FOUND }
        : current;
    }
    const patch = {
      state: providerObservation.state,
      dispatchState: 'provider_outcome',
      providerOutcomeAt: now().toISOString(),
      providerReference: providerObservation.providerReference ?? null,
      effectiveAt: providerObservation.effectiveAt ?? null,
      error: providerObservation.error ?? null,
    };
    if (claim) {
      await updateClaimed(target, claim, patch, true);
    } else {
      await input.store.atomic(target.subscriptionId, async transaction => {
        assertBillingSubscriptionTarget(target, transaction.subscription?.value);
        const retained = await transaction.getEffect(current.effectId);
        if (!retained) throw new Error(`Billing subscription effect ${current.effectId} disappeared during observation.`);
        assertBillingSubscriptionTarget(target, retained.value);
        await transaction.updateEffect(current.effectId, patch);
        const active = billingClaimFromSubscription(transaction.subscription.value);
        if (active?.effectId === current.effectId && billingEffectClaimMatches(retained.value, active)) {
          await transaction.updateSubscription({ effectClaimId: null, effectClaimState: null, effectClaimOwner: null, effectClaimLeaseExpiresAt: null });
        }
      });
    }
    const updated = await input.store.getEffect(current.effectId);
    return updated ? billingSubscriptionEffectObservation(updated.value) : current;
  };

  const dispatch = async (
    target: BillingSubscriptionTarget,
    intentId: string,
    expectedRevision: string,
    effectId: string,
    operation: BillingSubscriptionEffectOperation,
    payloadDigest: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<BillingSubscriptionEffectObservation> => {
    const latest = async (fallback: BillingSubscriptionEffectObservation) => {
      const retained = await input.store.getEffect(effectId);
      return retained ? billingSubscriptionEffectObservation(retained.value) : fallback;
    };
    const acquired = await acquire(target, intentId, expectedRevision, effectId, operation, payloadDigest, payload);
    if (!acquired.claim) return acquired.observation;
    const claim = acquired.claim;
    if (claim.recovering) {
      const effect = await input.store.getEffect(effectId);
      if (!effect) throw new Error(`Billing subscription effect ${effectId} disappeared after claim takeover.`);
      const recovered = await reconcile(effect, target, true, claim);
      if (recovered.error !== BILLING_PROVIDER_EFFECT_NOT_FOUND) return recovered;
    }
    const method = operation === 'change'
      ? input.payments.dispatchSubscriptionChange
      : input.payments.dispatchSubscriptionCancellation;
    if (typeof method !== 'function') {
      const error = `Billing provider does not implement mandatory ${operation} exact dispatch.`;
      await updateClaimed(target, claim, { state: 'failed', dispatchState: 'reserved', error }, true);
      return { effectId, intentId, expectedRevision, operation, state: 'failed', dispatchState: 'reserved', target, error };
    }
    const providerInput = {
      principalScope: target.principalScope,
      providerSubscriptionId: target.providerSubscriptionId,
      ...(operation === 'change'
        ? { items: [{ price: String(Reflect.get(payload, 'plan')) }], timing: Reflect.get(payload, 'timing'), proration: Reflect.get(payload, 'proration') }
        : { timing: Reflect.get(payload, 'timing') }),
      idempotencyKey: effectId,
    };
    let providerResult: BillingProviderDispatchResult<SubscriptionChangeResult | SubscriptionCancellationResult>;
    try {
      providerResult = await (method as (value: unknown) => Promise<BillingProviderDispatchResult<SubscriptionChangeResult | SubscriptionCancellationResult>>)(providerInput);
    } catch (error) {
      providerResult = { providerCallEntered: true, outcome: 'unknown', error: `provider threw without structured entry evidence: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (!providerResult || typeof providerResult !== 'object' || typeof providerResult.providerCallEntered !== 'boolean'
      || (!providerResult.providerCallEntered && typeof providerResult.error !== 'string')
      || (providerResult.providerCallEntered && providerResult.outcome === 'unknown' && typeof providerResult.error !== 'string')
      || (providerResult.providerCallEntered && providerResult.outcome === 'applied' && (!providerResult.result || typeof providerResult.result !== 'object'))) {
      providerResult = { providerCallEntered: true, outcome: 'unknown', error: 'provider returned malformed entry evidence' };
    }
    if (!providerResult.providerCallEntered) {
      const error = providerResult.error.slice(0, 500);
      const failed = { effectId, intentId, expectedRevision, operation, state: 'failed' as const, dispatchState: 'reserved' as const, target, error };
      return await updateClaimed(target, claim, { state: 'failed', dispatchState: 'reserved', error }, true)
        ? failed
        : latest(failed);
    }
    if (providerResult.outcome === 'unknown') {
      const error = providerResult.error.slice(0, 500);
      const unknown = { effectId, intentId, expectedRevision, operation, state: 'unknown' as const, dispatchState: 'dispatch_started' as const, target, error };
      return await updateClaimed(target, claim, { state: 'unknown', dispatchState: 'dispatch_started', dispatchStartedAt: now().toISOString(), error }, false)
        ? unknown
        : latest(unknown);
    }
    const result = providerResult.result;
    const applied = { effectId, intentId, expectedRevision, operation, state: 'applied' as const, dispatchState: 'provider_outcome' as const, target, providerReference: result.providerSubscriptionId, effectiveAt: result.effectiveAt };
    if (!await updateClaimed(target, claim, {
      state: 'applied',
      dispatchState: 'provider_outcome',
      dispatchStartedAt: now().toISOString(),
      providerOutcomeAt: now().toISOString(),
      providerReference: result.providerSubscriptionId,
      effectiveAt: result.effectiveAt,
      error: null,
    }, true)) return latest(applied);
    return applied;
  };

  const coordinator: BillingExactCoordinator = {
    change(change) {
      const payload = { plan: change.plan, timing: change.timing, proration: change.proration ?? 'none' };
      const effectId = billingSubscriptionIntentEffectIdentity(change.intentId);
      return dispatch(change.target, change.intentId, change.expectedRevision, effectId, 'change', billingSubscriptionEffectPayloadDigest('change', payload), payload);
    },
    cancel(cancellation) {
      const payload = { timing: cancellation.timing };
      const effectId = billingSubscriptionIntentEffectIdentity(cancellation.intentId);
      return dispatch(cancellation.target, cancellation.intentId, cancellation.expectedRevision, effectId, 'cancel', billingSubscriptionEffectPayloadDigest('cancel', payload), payload);
    },
    async observe(observation) {
      const authorization = await input.store.getObservationAuthorization(observation.reauthorization.authorityId);
      assertCurrentBillingObservationAuthorization(observation.effectId, observation.target, observation.reauthorization, authorization?.value);
      const subscription = await input.store.getSubscription(observation.target.subscriptionId);
      const effect = await input.store.getEffect(observation.effectId);
      if (!effect) throw new Error(`Billing subscription effect ${observation.effectId} does not exist.`);
      assertBillingSubscriptionTarget(observation.target, effect.value);
      const current = billingSubscriptionEffectObservation(effect.value);
      if (current.resolution === 'authorized_no_replay'
        || (current.state !== 'pending' && current.state !== 'unknown')) return current;
      assertBillingSubscriptionTarget(observation.target, subscription?.value);
      return reconcile(effect, observation.target, false, billingClaimFromSubscription(subscription.value));
    },
    resolveUnknown(resolution) {
      return input.store.atomic(resolution.target.subscriptionId, async transaction => {
        assertBillingSubscriptionTarget(resolution.target, transaction.subscription?.value);
        const authorization = await transaction.getObservationAuthorization(resolution.reauthorization.authorityId);
        assertCurrentBillingObservationAuthorization(resolution.effectId, resolution.target, resolution.reauthorization, authorization?.value);
        const effect = await transaction.getEffect(resolution.effectId);
        if (!effect) throw new Error(`Billing subscription effect ${resolution.effectId} does not exist.`);
        assertBillingSubscriptionTarget(resolution.target, effect.value);
        const current = billingSubscriptionEffectObservation(effect.value);
        if (current.state !== 'pending' && current.state !== 'unknown') return current;
        const resolvedAt = now().toISOString();
        await transaction.updateEffect(resolution.effectId, {
          resolution: 'authorized_no_replay',
          resolvedAt,
          resolvedAuthorityId: resolution.reauthorization.authorityId,
          error: `Authorized no-replay resolution: ${resolution.reason}`.slice(0, 500),
        });
        const active = billingClaimFromSubscription(transaction.subscription.value);
        if (active && active.effectId === resolution.effectId && billingEffectClaimMatches(effect.value, active)) {
          await transaction.updateSubscription({ effectClaimId: null, effectClaimState: null, effectClaimOwner: null, effectClaimLeaseExpiresAt: null });
        }
        return { ...current, resolution: 'authorized_no_replay' as const, resolvedAt, resolvedAuthorityId: resolution.reauthorization.authorityId, error: `Authorized no-replay resolution: ${resolution.reason}`.slice(0, 500) };
      });
    },
    replaceFromProvider(event, observedRevision, localSubscriptionId = event.subscriptionId) {
      return input.store.atomic(localSubscriptionId, async transaction => {
        if (!transaction.subscription) return 'missing';
        const current = transaction.subscription.value;
        const previousTime = String(current.providerOccurredAt);
        if (observedRevision !== undefined) {
          // A current-state read may outlive the local revision it observed.
          // Retry the read if a concurrent projection or exact effect won.
          assertBillingSubscriptionRevision(observedRevision, current);
        } else if (Date.parse(previousTime) >= Date.parse(event.occurredAt)) {
          return 'stale';
        }
        if (current.effectClaimId) {
          throw new Error(`Billing subscription ${event.subscriptionId} has an active exact effect claim; retry replacement after claim resolution.`);
        }
        const providerIdentityChanged = current.provider !== event.provider
          || current.providerSubscriptionId !== event.subscriptionId;
        const status = billingEventSubscriptionStatus(event);
        // The scope owns one local Subscription row. A settled repurchase
        // replaces its provider reference and advances the exact generation.
        if (observedRevision !== undefined && providerIdentityChanged
          && (current.provider !== event.provider || current.principalScope !== event.principalScope
            || current.status !== 'cancelled' || status !== 'active')) {
          return 'stale';
        }
        if (observedRevision !== undefined && !providerIdentityChanged
          && current.principalScope === event.principalScope && current.providerCustomerId === event.customerId
          && current.planId === event.plan && current.status === status
          && current.cancelAtPeriodEnd === event.cancelAtPeriodEnd
          && Date.parse(String(current.periodStart)) === Date.parse(event.periodStart)
          && Date.parse(String(current.periodEnd)) === Date.parse(event.periodEnd)) {
          return 'stale';
        }
        await transaction.updateSubscription({
          principalScope: event.principalScope,
          planId: event.plan,
          provider: event.provider,
          providerCustomerId: event.customerId,
          providerSubscriptionId: event.subscriptionId,
          generation: billingSubscriptionGeneration(Reflect.get(transaction.subscription.value, 'generation'), providerIdentityChanged),
          migrationVersion: BILLING_EXACT_MIGRATION_VERSION,
          status,
          ...(event.cancelAtPeriodEnd === undefined ? {} : { cancelAtPeriodEnd: event.cancelAtPeriodEnd }),
          periodStart: event.periodStart,
          periodEnd: event.periodEnd,
          providerOccurredAt: Date.parse(previousTime) > Date.parse(event.occurredAt) ? previousTime : event.occurredAt,
        });
        return 'updated';
      });
    },
  };
  return Object.freeze(coordinator);
}

export interface BillingPostgresSession {
  query<TRow extends Record<string, unknown> = Record<string, unknown>>(
    statement: string,
    parameters?: readonly unknown[],
  ): Promise<{ readonly rows: readonly TRow[] }>;
}

export interface BillingPostgresClient extends BillingPostgresSession {
  transaction<TResult>(
    handler: (transaction: BillingPostgresSession) => Promise<TResult>,
  ): Promise<TResult>;
}

/**
 * PostgreSQL-compatible durable repository for the exact Billing state
 * machine. Tests and standalone workers use this same production adapter;
 * table setup remains owned by the application schema.
 */
export function createBillingPostgresExactStore(database: BillingPostgresClient): BillingExactDurableStore & BillingRetainedMigrationStore {
  const subscription = async (client: BillingPostgresSession, id: string, lock = false) => {
    const result = await client.query(`SELECT * FROM archimancy_subscriptions WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
    const row = result.rows[0];
    return row ? { value: { ...billingPostgresRecord(row), subscriptionId: String(row.id) } } : undefined;
  };
  const effect = async (client: BillingPostgresSession, id: string, lock = false) => {
    const result = await client.query(`SELECT * FROM archimancy_billing_subscription_effects WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
    const row = result.rows[0];
    return row ? { value: billingPostgresRecord(row) } : undefined;
  };
  const checkpoint = async (client: BillingPostgresSession) => {
    const result = await client.query('SELECT * FROM archimancy_billing_migration_checkpoints WHERE id = $1', [BILLING_EXACT_MIGRATION_ID]);
    const row = result.rows[0];
    return row ? { value: billingPostgresRecord(row) } : undefined;
  };
  const authorization = async (client: BillingPostgresSession, id: string) => {
    const result = await client.query('SELECT * FROM archimancy_billing_observation_authorizations WHERE id = $1', [id]);
    const row = result.rows[0];
    return row ? { value: billingPostgresRecord(row) } : undefined;
  };
  const update = async (
    client: BillingPostgresSession,
    table: 'archimancy_subscriptions' | 'archimancy_billing_subscription_effects',
    id: string,
    patch: Readonly<Record<string, unknown>>,
    claimAbsent = false,
  ): Promise<boolean> => {
    const allowed = table === 'archimancy_subscriptions'
      ? billingSubscriptionPostgresColumns
      : billingEffectPostgresColumns;
    const entries = Object.entries(patch).filter(([property]) => allowed[property]);
    if (entries.length === 0) return true;
    const values = entries.map(([property, value]) => property === 'payload' ? JSON.stringify(value) : value);
    const assignments = entries.map(([property], index) => `${allowed[property]} = $${index + 2}${property === 'payload' ? '::jsonb' : ''}`);
    if (!entries.some(([property]) => property === 'revision')) {
      assignments.push("revision = ((revision)::bigint + 1)::text");
    }
    const result = await client.query(
      `UPDATE ${table} SET ${assignments.join(', ')} WHERE id = $1${claimAbsent ? ' AND effect_claim_id IS NULL' : ''} RETURNING id`,
      [id, ...values],
    );
    return result.rows.length === 1;
  };
  const store: BillingExactDurableStore & BillingRetainedMigrationStore = {
    async atomic(subscriptionId, handler) {
      return database.transaction(async transaction => {
        const current = await subscription(transaction, subscriptionId, true);
        return handler({
          subscription: current,
          getEffect: id => effect(transaction, id, true),
          async createEffect(value) {
            await transaction.query(`INSERT INTO archimancy_billing_subscription_effects
              (id, intent_id, expected_revision, identity_version, subscription_id, principal_scope, provider, provider_subscription_id, generation, operation, payload_digest, payload, migration_version, state, dispatch_state, claim_epoch, revision)
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, 0, '1')`, [
              value.id,
              value.intentId,
              value.expectedRevision,
              value.identityVersion,
              value.subscriptionId,
              value.principalScope,
              value.provider,
              value.providerSubscriptionId,
              value.generation,
              value.operation,
              value.payloadDigest,
              JSON.stringify(value.payload ?? {}),
              value.migrationVersion,
              value.state,
              value.dispatchState,
            ]);
            const created = await effect(transaction, String(value.id), true);
            if (!created) throw new Error(`Billing subscription effect ${String(value.id)} was not visible after insert.`);
            return created;
          },
          getMigrationCheckpoint: () => checkpoint(transaction),
          getObservationAuthorization: id => authorization(transaction, id),
          async updateSubscription(patch) {
            if (!current) throw new Error(`Billing subscription ${subscriptionId} does not exist.`);
            if (!await update(transaction, 'archimancy_subscriptions', subscriptionId, patch)) {
              throw new Error(`Billing subscription ${subscriptionId} disappeared during its atomic transaction.`);
            }
            Object.assign(current.value, patch);
          },
          async updateEffect(id, patch) {
            if (!await update(transaction, 'archimancy_billing_subscription_effects', id, patch)) {
              throw new Error(`Billing subscription effect ${id} disappeared during its atomic transaction.`);
            }
          },
        });
      });
    },
    getSubscription: id => subscription(database, id),
    getEffect: id => effect(database, id),
    getObservationAuthorization: id => authorization(database, id),
    subscriptions: {
      async page({ afterId = '', limit }) {
        const result = await database.query('SELECT * FROM archimancy_subscriptions WHERE id > $1 ORDER BY id LIMIT $2', [afterId, limit]);
        return result.rows.map(row => ({ value: billingPostgresRecord(row) }));
      },
      edit(id, patch, guard) {
        return database.transaction(transaction => update(transaction, 'archimancy_subscriptions', id, patch, guard?.claimAbsent === true));
      },
    },
    effects: {
      async page({ afterId = '', limit }) {
        const result = await database.query('SELECT * FROM archimancy_billing_subscription_effects WHERE id > $1 ORDER BY id LIMIT $2', [afterId, limit]);
        return result.rows.map(row => ({ value: billingPostgresRecord(row) }));
      },
      edit(id, patch) {
        return database.transaction(transaction => update(transaction, 'archimancy_billing_subscription_effects', id, patch));
      },
    },
    async readCheckpoint() {
      const current = await checkpoint(database);
      if (!current) return undefined;
      const value = current.value;
      const phase = Reflect.get(value, 'phase');
      if (phase !== 'subscriptions' && phase !== 'effects' && phase !== 'complete') {
        throw new Error('Billing migration checkpoint phase is invalid.');
      }
      return {
        requiredVersion: String(Reflect.get(value, 'requiredVersion')),
        phase,
        ...(typeof Reflect.get(value, 'subscriptionCursor') === 'string' ? { subscriptionCursor: String(Reflect.get(value, 'subscriptionCursor')) } : {}),
        ...(typeof Reflect.get(value, 'effectCursor') === 'string' ? { effectCursor: String(Reflect.get(value, 'effectCursor')) } : {}),
      };
    },
    compareAndSetCheckpoint(expected, next) {
      return database.transaction(async transaction => {
        const result = await transaction.query('SELECT * FROM archimancy_billing_migration_checkpoints WHERE id = $1 FOR UPDATE', [BILLING_EXACT_MIGRATION_ID]);
        const row = result.rows[0];
        const current = row ? billingMigrationCheckpointFromRecord(billingPostgresRecord(row)) : undefined;
        if (JSON.stringify(current) !== JSON.stringify(expected)) return false;
        if (!row) {
          await transaction.query(`INSERT INTO archimancy_billing_migration_checkpoints
            (id, required_version, phase, subscription_cursor, effect_cursor, completed_at, revision)
            VALUES ($1, $2, $3, $4, $5, $6, '1')`, [BILLING_EXACT_MIGRATION_ID, next.requiredVersion, next.phase, next.subscriptionCursor ?? null, next.effectCursor ?? null, next.phase === 'complete' ? new Date().toISOString() : null]);
        } else {
          await transaction.query(`UPDATE archimancy_billing_migration_checkpoints
            SET required_version = $2, phase = $3, subscription_cursor = $4, effect_cursor = $5, completed_at = $6
            WHERE id = $1`, [BILLING_EXACT_MIGRATION_ID, next.requiredVersion, next.phase, next.subscriptionCursor ?? null, next.effectCursor ?? null, next.phase === 'complete' ? new Date().toISOString() : null]);
        }
        return true;
      });
    },
  };
  return store;
}

const billingSubscriptionPostgresColumns: Readonly<Record<string, string>> = Object.freeze({
  principalScope: 'principal_scope', planId: 'plan_id', provider: 'provider', providerCustomerId: 'provider_customer_id',
  providerSubscriptionId: 'provider_subscription_id', generation: 'generation', migrationVersion: 'migration_version',
  status: 'status', cancelAtPeriodEnd: 'cancel_at_period_end',
  periodStart: 'period_start', periodEnd: 'period_end', providerOccurredAt: 'provider_occurred_at',
  effectClaimId: 'effect_claim_id', effectClaimState: 'effect_claim_state', effectClaimOwner: 'effect_claim_owner',
  effectClaimEpoch: 'effect_claim_epoch', effectClaimLeaseExpiresAt: 'effect_claim_lease_expires_at',
  revision: 'revision',
});

const billingEffectPostgresColumns: Readonly<Record<string, string>> = Object.freeze({
  intentId: 'intent_id', expectedRevision: 'expected_revision', identityVersion: 'identity_version',
  migrationVersion: 'migration_version', generation: 'generation', payload: 'payload', state: 'state', dispatchState: 'dispatch_state',
  claimOwner: 'claim_owner', claimEpoch: 'claim_epoch', claimLeaseExpiresAt: 'claim_lease_expires_at', dispatchStartedAt: 'dispatch_started_at',
  providerOutcomeAt: 'provider_outcome_at', providerReference: 'provider_reference', effectiveAt: 'effective_at', error: 'error',
  resolution: 'resolution', resolvedAt: 'resolved_at', resolvedAuthorityId: 'resolved_authority_id', revision: 'revision',
});

function billingPostgresRecord(row: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => {
    const timestamp = key.endsWith('_at') && (typeof value === 'string' || value instanceof Date)
      ? Date.parse(String(value))
      : Number.NaN;
    return [
      key.replace(/_([a-z])/gu, (_match, letter: string) => letter.toUpperCase()),
      Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : value,
    ];
  }));
}

function billingMigrationCheckpointFromRecord(value: Readonly<Record<string, unknown>>): BillingRetainedMigrationCheckpoint {
  const phase = Reflect.get(value, 'phase');
  if (phase !== 'subscriptions' && phase !== 'effects' && phase !== 'complete') throw new Error('Billing migration checkpoint phase is invalid.');
  return {
    requiredVersion: String(Reflect.get(value, 'requiredVersion')),
    phase,
    ...(typeof Reflect.get(value, 'subscriptionCursor') === 'string' ? { subscriptionCursor: String(Reflect.get(value, 'subscriptionCursor')) } : {}),
    ...(typeof Reflect.get(value, 'effectCursor') === 'string' ? { effectCursor: String(Reflect.get(value, 'effectCursor')) } : {}),
  };
}
export interface BillingSubscriptionCancellationInput {
  readonly principalScope: string;
  readonly timing: BillingChangeTiming;
  readonly idempotencyKey: string;
}
export interface BillingSubscriptionResumeInput {
  readonly principalScope: string;
  readonly idempotencyKey: string;
}
export type BillingMeteredUsageInput = Omit<
  BillingUsageReportInput,
  'providerCustomerId'
>;

export interface PaymentWebhookInput {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
}

export interface PaymentProviderEvent {
  readonly provider: string;
  readonly id: string;
  readonly customerId: string;
  readonly subscriptionId: string;
  readonly principalScope: string;
  readonly plan: string;
  readonly status: 'active' | 'pastDue' | 'cancelled';
  readonly occurredAt: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly rawType: string;
  /** Catalog-backed events require a current-state read before projection. */
  readonly catalog?: string;
  readonly cancelAtPeriodEnd?: boolean;
}

export interface ApplicationPaymentProvider {
  /** Stable provider identity persisted in BillingCustomer/Subscription rows. */
  readonly provider: string;
  readonly kind: string;
  readonly mode: PaymentMode;
  readonly capabilities: BillingProviderCapabilities;
  /** Private profile adapters expose identity as a callable alongside their effects. */
  identity?(): Promise<string>;
  startCheckout(input: PaymentCheckoutInput): Promise<PaymentCheckout>;
  openPortal(input: PaymentPortalInput): Promise<PaymentPortal>;
  syncCatalog?(input: BillingCatalogSyncInput): Promise<readonly BillingCatalogSyncAction[]>;
  createCoupon?(input: BillingCouponCreateInput): Promise<BillingCoupon>;
  createPromotionCode?(input: BillingPromotionCodeCreateInput): Promise<BillingPromotionCode>;
  updatePromotionCode?(input: BillingPromotionCodeUpdateInput): Promise<BillingPromotionCode>;
  listPromotionCodes?(input?: BillingPromotionCodeListInput): Promise<readonly BillingPromotionCode[]>;
  previewSubscriptionChange?(
    input: SubscriptionChangeInput,
  ): Promise<SubscriptionChangePreview>;
  changeSubscription?(
    input: SubscriptionChangeInput,
  ): Promise<SubscriptionChangeResult>;
  cancelSubscription?(
    input: SubscriptionCancellationInput,
  ): Promise<SubscriptionCancellationResult>;
  /** Exact adapters report provider-call entry and never reject this promise. */
  dispatchSubscriptionChange?(
    input: SubscriptionChangeInput,
  ): Promise<BillingProviderDispatchResult<SubscriptionChangeResult>>;
  /** Exact adapters report provider-call entry and never reject this promise. */
  dispatchSubscriptionCancellation?(
    input: SubscriptionCancellationInput,
  ): Promise<BillingProviderDispatchResult<SubscriptionCancellationResult>>;
  /** Read the provider's authoritative result without submitting a new effect. */
  observeSubscriptionChange?(
    input: SubscriptionChangeInput,
  ): Promise<SubscriptionEffectProviderObservation>;
  /** Read the provider's authoritative result without submitting a new effect. */
  observeSubscriptionCancellation?(
    input: SubscriptionCancellationInput,
  ): Promise<SubscriptionEffectProviderObservation>;
  resumeSubscription?(
    input: Omit<SubscriptionCancellationInput, 'timing'>,
  ): Promise<SubscriptionCancellationResult>;
  reportUsage?(input: BillingUsageReportInput): Promise<BillingUsageReport>;
  verifyWebhook?(input: PaymentWebhookInput): Promise<PaymentProviderEvent>;
  refreshWebhookSubscription?(event: PaymentProviderEvent): Promise<PaymentProviderEvent>;
}

export const PaymentProvider =
  defineApplicationProvider<ApplicationPaymentProvider>({
    interface: 'PaymentProvider',
    version: 'v1alpha1',
    description:
      'Provider-neutral checkout, billing portal, and authenticated subscription events.',
    requirements: [
      'checkout and portal calls are idempotent',
      'webhook events are authenticated before publication',
      'subscription-changing providers return structured provider-call entry and expose exact effect observation',
    ],
    guarantees: [
      'provider credentials never enter browser contracts',
      'subscription facts remain provider-neutral',
      'exact subscription effects retain durable target, dispatch, and reconciliation evidence',
    ],
    runtime: {
      operations: {
        identity: {
          module: '@archimancy/billing/runtime',
          export: 'identifyPaymentProvider',
          access: 'none',
        },
        startCheckout: {
          module: '@archimancy/billing/runtime',
          export: 'startPaymentCheckout',
          access: {
            kind: 'provider',
            operations: ['secret.read', 'network.connect'],
          },
        },
        syncCatalog: {
          module: '@archimancy/billing/runtime',
          export: 'syncPaymentCatalog',
          access: { kind: 'provider', operations: ['secret.read', 'network.connect'] },
        },
        createCoupon: {
          module: '@archimancy/billing/runtime',
          export: 'createPaymentCoupon',
          access: { kind: 'provider', operations: ['secret.read', 'network.connect'] },
        },
        createPromotionCode: {
          module: '@archimancy/billing/runtime',
          export: 'createPaymentPromotionCode',
          access: { kind: 'provider', operations: ['secret.read', 'network.connect'] },
        },
        updatePromotionCode: {
          module: '@archimancy/billing/runtime',
          export: 'updatePaymentPromotionCode',
          access: { kind: 'provider', operations: ['secret.read', 'network.connect'] },
        },
        listPromotionCodes: {
          module: '@archimancy/billing/runtime',
          export: 'listPaymentPromotionCodes',
          access: { kind: 'provider', operations: ['secret.read', 'network.connect'] },
        },
        openPortal: {
          module: '@archimancy/billing/runtime',
          export: 'openPaymentPortal',
          access: {
            kind: 'provider',
            operations: ['secret.read', 'network.connect'],
          },
        },
        previewSubscriptionChange: {
          module: '@archimancy/billing/runtime',
          export: 'previewPaymentSubscriptionChange',
          access: {
            kind: 'provider',
            operations: ['secret.read', 'network.connect'],
          },
        },
        changeSubscription: {
          module: '@archimancy/billing/runtime',
          export: 'changePaymentSubscription',
          access: {
            kind: 'provider',
            operations: ['secret.read', 'network.connect'],
          },
        },
        cancelSubscription: {
          module: '@archimancy/billing/runtime',
          export: 'cancelPaymentSubscription',
          access: {
            kind: 'provider',
            operations: ['secret.read', 'network.connect'],
          },
        },
        dispatchSubscriptionChange: {
          module: '@archimancy/billing/runtime',
          export: 'dispatchPaymentSubscriptionChange',
          access: { kind: 'provider', operations: ['secret.read', 'network.connect'] },
        },
        dispatchSubscriptionCancellation: {
          module: '@archimancy/billing/runtime',
          export: 'dispatchPaymentSubscriptionCancellation',
          access: { kind: 'provider', operations: ['secret.read', 'network.connect'] },
        },
        observeSubscriptionChange: {
          module: '@archimancy/billing/runtime',
          export: 'observePaymentSubscriptionChange',
          access: { kind: 'provider', operations: ['secret.read', 'network.connect'] },
        },
        observeSubscriptionCancellation: {
          module: '@archimancy/billing/runtime',
          export: 'observePaymentSubscriptionCancellation',
          access: { kind: 'provider', operations: ['secret.read', 'network.connect'] },
        },
        resumeSubscription: {
          module: '@archimancy/billing/runtime',
          export: 'resumePaymentSubscription',
          access: {
            kind: 'provider',
            operations: ['secret.read', 'network.connect'],
          },
        },
        reportUsage: {
          module: '@archimancy/billing/runtime',
          export: 'reportPaymentUsage',
          access: {
            kind: 'provider',
            operations: ['secret.read', 'network.connect'],
          },
        },
        verifyWebhook: {
          module: '@archimancy/billing/runtime',
          export: 'verifyPaymentWebhook',
          access: {
            kind: 'provider',
            operations: ['secret.read'],
          },
        },
        refreshWebhookSubscription: {
          module: '@archimancy/billing/runtime',
          export: 'refreshPaymentWebhookSubscription',
          access: { kind: 'provider', operations: ['secret.read', 'network.connect'] },
        },
      },
      bind(implementation) {
        // Private branches deliver credential/configuration proofs through the
        // selected provider constructor instead of the legacy worker env binder.
        if (applicationProviderPrivateRuntimeFor(implementation)) return {};
        const runtime = applicationPaymentProviderRuntime(implementation);
        if (!runtime) {
          throw new Error(
            `Payment provider ${implementation.kind} has no portable managed-worker runtime binding.`,
          );
        }
        return runtime;
      },
    },
    accepts(value): value is ApplicationPaymentProvider {
      return Boolean(
        value
          && typeof value === 'object'
          && typeof Reflect.get(value, 'provider') === 'string'
          && typeof Reflect.get(value, 'kind') === 'string'
          && (Reflect.get(value, 'mode') === 'simulated'
            || Reflect.get(value, 'mode') === 'live'
            || Reflect.get(value, 'mode') === 'test')
          && typeof Reflect.get(value, 'capabilities') === 'object'
          && typeof Reflect.get(value, 'startCheckout') === 'function'
          && typeof Reflect.get(value, 'openPortal') === 'function'
          && (Reflect.get(Reflect.get(value, 'capabilities'), 'subscriptionChanges') !== true
            || (typeof Reflect.get(value, 'dispatchSubscriptionChange') === 'function'
              && typeof Reflect.get(value, 'dispatchSubscriptionCancellation') === 'function'
              && typeof Reflect.get(value, 'observeSubscriptionChange') === 'function'
              && typeof Reflect.get(value, 'observeSubscriptionCancellation') === 'function')),
      );
    },
  });

export { LocalPayments, type LocalPaymentProviderOptions };
export {
  disabledPaymentProvider,
  disabledPayments,
  type DisabledPaymentProviderOptions,
  type DisabledPaymentWebhookErrorSpec,
};

export interface DisabledPaymentCapabilityOptions {
  /** Stable provider identity (default: 'disabled'). */
  readonly provider?: string;
  /** Stable lowercase adapter identity for defineApplicationProviderRuntime (default: 'billing-disabled'). */
  readonly implementation?: string;
  /** HTTP status returned when payment actions are invoked (default: 409). */
  readonly status?: number;
  /** Machine-readable error code returned when payment actions are invoked (default: 'billing_unavailable'). */
  readonly code?: string;
  /**
   * Optional webhook refusal for verifyWebhook (for example
   * 'authentication-failed', { reason: 'authentication-failed', message }, or a
   * factory returning a coded ApplicationWebhookRefusalError).
   */
  readonly webhookError?: DisabledPaymentWebhookErrorSpec | (() => Error);
  /** Optional capability implementation identifier tag passed to `.identified(...)`. */
  readonly id?: string;
}

/**
 * Private-runtime capability implementation for deployments without a
 * provisioned payment processor, ready to bind in `profile.provide(...)`.
 */
export function disabledPaymentCapability(
  token: ReturnType<typeof PaymentProvider.named> = PaymentProvider.named('primary'),
  options: DisabledPaymentCapabilityOptions = {},
) {
  const validate = PaymentProvider.accepts;
  if (!validate) throw new Error('PaymentProvider must declare a runtime guard.');
  const implementation = options.implementation ?? 'billing-disabled';
  const provider = options.provider ?? 'disabled';
  const status = options.status ?? 409;
  const code = options.code ?? 'billing_unavailable';
  const webhookError = options.webhookError !== undefined
    ? normalizeDisabledPaymentWebhookErrorSpec(options.webhookError)
    : undefined;
  disabledPayments({ provider, status, code, ...(webhookError ? { webhookError } : {}) });
  const parameters = {
    kind: implementation,
    provider,
    status,
    code,
    ...(webhookError ? { webhookError } : {}),
  };
  const runtime = defineApplicationProviderRuntime(token, {
    implementation,
    parameters,
    validate,
    construct: resolved => disabledPayments({
      provider: resolved.parameters.provider,
      status: resolved.parameters.status,
      code: resolved.parameters.code,
      ...(resolved.parameters.webhookError ? { webhookError: resolved.parameters.webhookError } : {}),
    }),
  });
  const capability = defineApplicationCapabilityImplementation(token, {
    provider: { package: '@archimancy/billing', export: 'disabledPaymentCapability', version: '0.1.0' },
    configuration: parameters,
    runtimeAdapter: '@archimancy/billing',
    readiness: 'billing.payments.ready.v1',
    lifecycle: 'application',
    migration: 'billing.payments.migration.v1',
    maturity: 'beta',
    value: runtime,
  });
  return options.id ? capability.identified(options.id) : capability;
}

/** Provider-neutral payment adapter constructors for Archimancy profiles. */
export const Payments = Object.freeze({
  disabled: disabledPayments,
  disabledCapability: disabledPaymentCapability,
  simulated: LocalPayments.simulated,
  withReturnOrigin: withPaymentReturnOrigin,
});

function installBilling(
  application: Pick<KubernetesApplicationBuilder, 'inject' | 'role'>,
  provider: ReturnType<typeof PaymentProvider.named>,
) {
  const binding = application.inject(provider);
  const privateRuntime = binding.profile.branches.every(branch => branch.privateRuntime !== undefined);
  const privateMembers = Object.keys(PaymentProvider.callableRuntime?.operations ?? {});
  // typecast: the maintained callable runtime keys name ApplicationPaymentProvider
  // methods. The compiler hydrates their callbacks from this exact private binding.
  const payments = privateRuntime
    ? Object.fromEntries(privateMembers.map(member => [member, privateProviderOperation(binding, member)])) as unknown as ApplicationPaymentProvider
    : binding;
  const subscriptions = promotedBillingModel(applicationSubscriptions);
  const subscriptionEffects = promotedBillingModel(applicationBillingSubscriptionEffects);
  const migrationCheckpoints = promotedBillingModel(applicationBillingMigrationCheckpoints);
  const observationAuthorizations = promotedBillingModel(applicationBillingObservationAuthorizations);
  const catalogEntitlements = promotedBillingModel(applicationBillingCatalogEntitlements);
  const customers = promotedBillingModel(applicationBillingCustomers);
  const paymentEvents = promotedBillingModel(applicationPaymentEvents);
  const exactStore: BillingExactDurableStore = {
    atomic(subscriptionId, handler) {
      return atomicApplicationNativeModelEdit(
        subscriptions.edit,
        subscriptionId,
        [
          subscriptionEffects.get,
          subscriptionEffects.edit,
          migrationCheckpoints.get,
          observationAuthorizations.get,
        ],
        async subscription => handler({
          subscription: { value: subscription.value },
          async getEffect(effectId) {
            const current = await subscriptionEffects.get(effectId);
            return current ? { value: current.value } : undefined;
          },
          async createEffect(value) {
            const created = await subscriptionEffects.insert(value as never);
            return { value: created.value };
          },
          async getMigrationCheckpoint() {
            const current = await migrationCheckpoints.get(BILLING_EXACT_MIGRATION_ID);
            return current ? { value: current.value } : undefined;
          },
          async getObservationAuthorization(authorityId) {
            const current = await observationAuthorizations.get(authorityId);
            return current ? { value: current.value } : undefined;
          },
          updateSubscription: patch => subscription.update(patch as never),
          updateEffect: (effectId, patch) => subscriptionEffects.edit(effectId, effect => effect.update(patch as never)),
        }),
      );
    },
    async getSubscription(subscriptionId) {
      const current = await subscriptions.get(subscriptionId);
      return current ? { value: current.value } : undefined;
    },
    async getEffect(effectId) {
      const current = await subscriptionEffects.get(effectId);
      return current ? { value: current.value } : undefined;
    },
    async getObservationAuthorization(authorityId) {
      const current = await observationAuthorizations.get(authorityId);
      return current ? { value: current.value } : undefined;
    },
  };
  const exactCoordinator = createBillingExactCoordinator({ store: exactStore, payments });
  const paymentProviderIdentity = privateRuntime
    ? privateProviderOperation<ApplicationPaymentProvider, [], Promise<string>>(binding, 'identity')
    : async function identifySelectedProvider(): Promise<string> {
        const active = resolveActiveApplicationProviderOperation(binding, 'identity');
        if (active) return active() as Promise<string>;
        return binding.provider;
      };
  const refreshProviderSubscription = privateRuntime
    ? privateProviderOperation<ApplicationPaymentProvider, [PaymentProviderEvent], Promise<PaymentProviderEvent>>(binding, 'refreshWebhookSubscription')
    : async function refreshLegacyProviderSubscription(event: PaymentProviderEvent): Promise<PaymentProviderEvent> {
        const refresh = payments.refreshWebhookSubscription;
        if (typeof refresh !== 'function') {
          throw new Error(`Billing provider ${payments.kind ?? 'payment'} does not support refreshWebhookSubscription.`);
        }
        return refresh.call(payments, event);
      };
  if (!privateRuntime) {
    for (const [member, operation] of [
      ['identity', paymentProviderIdentity],
      ['refreshWebhookSubscription', refreshProviderSubscription],
    ] as const) {
      const runtime = PaymentProvider.callableRuntime?.operations[member];
      if (!runtime) throw new Error(`PaymentProvider ${member} runtime operation is not registered.`);
      bindApplicationProviderDependencies(operation, [binding]);
      bindApplicationProviderOperation(operation, { member, runtime });
    }
  }

  async function scopedBillingCustomer(
    principalScope: string,
    provider: string,
    required: true,
  ): Promise<NonNullable<Awaited<ReturnType<typeof customers.find>>[number]>['value']>;
  async function scopedBillingCustomer(
    principalScope: string,
    provider: string,
    required: false,
  ): Promise<NonNullable<Awaited<ReturnType<typeof customers.find>>[number]>['value'] | undefined>;
  async function scopedBillingCustomer(
    principalScope: string,
    provider: string,
    required: boolean,
  ) {
    const matches = await customers.find({
      where: { principalScope, provider },
      limit: 2,
    });
    if (matches.length > 1) {
      throw new Error(
        `Billing customer mapping for ${principalScope}/${provider} is ambiguous.`,
      );
    }
    const customer = matches[0]?.value;
    if (!customer && required) {
      throw new Error(
        `Billing customer mapping for ${principalScope}/${provider} does not exist.`,
      );
    }
    return customer;
  }

  async function scopedBillingSubscription(
    principalScope: string,
    provider: string,
  ) {
    const matches = await subscriptions.find({
      where: { principalScope, provider },
      limit: 2,
    });
    if (matches.length !== 1) {
      throw new Error(
        matches.length === 0
          ? `Billing subscription for ${principalScope}/${provider} does not exist.`
          : `Billing subscription for ${principalScope}/${provider} is ambiguous.`,
      );
    }
    const subscription = matches[0];
    if (!subscription) {
      throw new Error(
        `Billing subscription for ${principalScope}/${provider} disappeared during resolution.`,
      );
    }
    return subscription.value;
  }

  async function recordBillingCustomer(
    principalScope: string,
    provider: string,
    providerCustomerId: string,
  ): Promise<void> {
    const byProviderIdentity = await customers.get(providerCustomerId);
    if (byProviderIdentity) {
      if (
        byProviderIdentity.value.principalScope !== principalScope
        || byProviderIdentity.value.provider !== provider
      ) {
        throw new Error(
          `Provider customer ${provider}/${providerCustomerId} is already mapped to another principal scope.`,
        );
      }
      return;
    }
    const byScope = await scopedBillingCustomer(
      principalScope,
      provider,
      false,
    );
    if (byScope) {
      throw new Error(
        `Billing customer mapping for ${principalScope}/${provider} cannot change from ${byScope.providerCustomerId} to ${providerCustomerId} without an explicit migration.`,
      );
    }
    await customers.create({
      id: providerCustomerId,
      principalScope,
      provider,
      providerCustomerId,
    });
  }

  async function startCheckout({ promotion, ...input }: BillingCheckoutInput) {
    const provider = payments;
    const providerIdentity = await paymentProviderIdentity();
    const customer = await scopedBillingCustomer(
      input.principalScope,
      providerIdentity,
      false,
    );
    const previousSubscriptions = promotion
      ? await subscriptions.find({ where: { principalScope: input.principalScope }, limit: 1 })
      : [];
    const checkout = await provider.startCheckout({
      ...input,
      ...(promotion && previousSubscriptions.length === 0 ? { promotion } : {}),
      ...(customer
        ? { providerCustomerId: customer.providerCustomerId }
        : {}),
    });
    if (checkout.providerCustomerId) {
      await recordBillingCustomer(
        input.principalScope,
        checkout.provider,
        checkout.providerCustomerId,
      );
    }
    return checkout;
  }

  async function syncBillingCatalog(input: BillingCatalogSyncInput) {
    const sync = payments.syncCatalog;
    if (typeof sync !== 'function') {
      throw new Error(`Billing provider ${payments.kind ?? 'payment'} does not support syncCatalog.`);
    }
    return sync.call(payments, input);
  }

  async function createCoupon(input: BillingCouponCreateInput): Promise<BillingCoupon> {
    const create = payments.createCoupon;
    if (typeof create !== 'function') {
      throw new Error(`Billing provider ${payments.kind ?? 'payment'} does not support createCoupon.`);
    }
    return create.call(payments, input);
  }

  async function createPromotionCode(
    input: BillingPromotionCodeCreateInput,
  ): Promise<BillingPromotionCode> {
    const create = payments.createPromotionCode;
    if (typeof create !== 'function') {
      throw new Error(`Billing provider ${payments.kind ?? 'payment'} does not support createPromotionCode.`);
    }
    return create.call(payments, input);
  }

  async function updatePromotionCode(
    input: BillingPromotionCodeUpdateInput,
  ): Promise<BillingPromotionCode> {
    const update = payments.updatePromotionCode;
    if (typeof update !== 'function') {
      throw new Error(`Billing provider ${payments.kind ?? 'payment'} does not support updatePromotionCode.`);
    }
    return update.call(payments, input);
  }

  async function deactivatePromotionCode(
    input: Omit<BillingPromotionCodeUpdateInput, 'active'>,
  ): Promise<BillingPromotionCode> {
    const update = payments.updatePromotionCode;
    if (typeof update !== 'function') {
      throw new Error(`Billing provider ${payments.kind ?? 'payment'} does not support updatePromotionCode.`);
    }
    return update.call(payments, { ...input, active: false });
  }

  async function listPromotionCodes(
    input?: BillingPromotionCodeListInput,
  ): Promise<readonly BillingPromotionCode[]> {
    const list = payments.listPromotionCodes;
    if (typeof list !== 'function') {
      throw new Error(`Billing provider ${payments.kind ?? 'payment'} does not support listPromotionCodes.`);
    }
    return list.call(payments, input);
  }

  async function openBillingPortal(input: BillingPortalInput) {
    const provider = payments;
    const providerIdentity = await paymentProviderIdentity();
    const customer = await scopedBillingCustomer(
      input.principalScope,
      providerIdentity,
      true,
    );
    return provider.openPortal({
      ...input,
      providerCustomerId: customer.providerCustomerId,
    });
  }

  async function previewSubscriptionChange(
    input: BillingSubscriptionChangeInput,
  ) {
    const provider = payments;
    const providerIdentity = await paymentProviderIdentity();
    const subscription = await scopedBillingSubscription(
      input.principalScope,
      providerIdentity,
    );
    const preview = provider.previewSubscriptionChange;
    if (typeof preview !== 'function') {
      throw new Error(`Billing provider ${provider.kind ?? 'payment'} does not support previewSubscriptionChange.`);
    }
    return preview.call(provider, {
      principalScope: input.principalScope,
      providerSubscriptionId: subscription.providerSubscriptionId,
      items: [{ price: input.plan }],
      timing: input.timing,
      ...(input.proration ? { proration: input.proration } : {}),
      idempotencyKey: input.idempotencyKey,
    });
  }

  async function changeSubscription(input: BillingSubscriptionChangeInput) {
    const provider = payments;
    const providerIdentity = await paymentProviderIdentity();
    const subscription = await scopedBillingSubscription(
      input.principalScope,
      providerIdentity,
    );
    const change = provider.changeSubscription;
    if (typeof change !== 'function') {
      throw new Error(`Billing provider ${provider.kind ?? 'payment'} does not support changeSubscription.`);
    }
    return change.call(provider, {
      principalScope: input.principalScope,
      providerSubscriptionId: subscription.providerSubscriptionId,
      items: [{ price: input.plan }],
      timing: input.timing,
      ...(input.proration ? { proration: input.proration } : {}),
      idempotencyKey: input.idempotencyKey,
    });
  }

  async function changeSubscriptionExact(input: BillingSubscriptionExactChangeInput): Promise<BillingSubscriptionEffectObservation> {
    return exactCoordinator.change(input);
  }

  async function cancelSubscription(
    input: BillingSubscriptionCancellationInput,
  ) {
    const provider = payments;
    const providerIdentity = await paymentProviderIdentity();
    const subscription = await scopedBillingSubscription(
      input.principalScope,
      providerIdentity,
    );
    const cancel = provider.cancelSubscription;
    if (typeof cancel !== 'function') {
      throw new Error(`Billing provider ${provider.kind ?? 'payment'} does not support cancelSubscription.`);
    }
    return cancel.call(provider, {
      ...input,
      providerSubscriptionId: subscription.providerSubscriptionId,
    });
  }

  async function cancelSubscriptionExact(input: BillingSubscriptionExactCancellationInput): Promise<BillingSubscriptionEffectObservation> {
    return exactCoordinator.cancel(input);
  }

  async function observeSubscriptionEffect(input: { readonly effectId: string; readonly target: BillingSubscriptionTarget; readonly reauthorization: BillingSubscriptionEffectReauthorization }): Promise<BillingSubscriptionEffectObservation> {
    return exactCoordinator.observe(input);
  }

  async function resolveSubscriptionEffectUnknown(input: BillingSubscriptionEffectUnknownResolutionInput): Promise<BillingSubscriptionEffectObservation> {
    return exactCoordinator.resolveUnknown(input);
  }

  async function replaceSubscriptionFromProvider(event: PaymentProviderEvent, observedRevision?: string, localSubscriptionId?: string): Promise<'missing' | 'stale' | 'updated'> {
    return exactCoordinator.replaceFromProvider(event, observedRevision, localSubscriptionId);
  }

  async function resumeSubscription(
    input: BillingSubscriptionResumeInput,
  ) {
    const provider = payments;
    const providerIdentity = await paymentProviderIdentity();
    const subscription = await scopedBillingSubscription(
      input.principalScope,
      providerIdentity,
    );
    const resume = provider.resumeSubscription;
    if (typeof resume !== 'function') {
      throw new Error(`Billing provider ${provider.kind ?? 'payment'} does not support resumeSubscription.`);
    }
    return resume.call(provider, {
      ...input,
      providerSubscriptionId: subscription.providerSubscriptionId,
    });
  }

  async function reportUsage(input: BillingMeteredUsageInput) {
    const provider = payments;
    const providerIdentity = await paymentProviderIdentity();
    const customer = await scopedBillingCustomer(
      input.principalScope,
      providerIdentity,
      true,
    );
    const report = provider.reportUsage;
    if (typeof report !== 'function') {
      throw new Error(`Billing provider ${provider.kind ?? 'payment'} does not support reportUsage.`);
    }
    return report.call(provider, {
      ...input,
      providerCustomerId: customer.providerCustomerId,
    });
  }

  async function verifyWebhook(input: PaymentWebhookInput) {
    const verify = payments.verifyWebhook;
    if (typeof verify !== 'function') {
      throw new Error(`Billing provider ${payments.kind ?? 'payment'} does not support verifyWebhook.`);
    }
    return verify.call(payments, input);
  }

  async function recordPaymentEvent(event: PaymentProviderEvent) {
    await paymentEvents.create({
      id: `${event.provider}:${event.id}`,
      provider: event.provider,
      providerEventId: event.id,
      principalScope: event.principalScope,
      providerSubscriptionId: event.subscriptionId,
      type: event.rawType,
      occurredAt: event.occurredAt,
      payload: event,
    });
    return { received: true as const, eventId: event.id };
  }
  bindApplicationCallableDependencies(recordPaymentEvent, [
    { identifier: 'paymentEvents.create', value: paymentEvents.create },
  ]);

  const maintainedDependencies = <TCallable extends CallableFunction>(
    callable: TCallable,
    providerOperations: readonly (keyof ApplicationPaymentProvider)[],
    dependencies: readonly { readonly identifier: string; readonly value: unknown }[],
  ) => {
    bindApplicationCallableDependencies(callable, [
      ...providerOperations.map((operation) => ({
        identifier: `payments.${String(operation)}`,
        value: payments[operation],
      })),
      ...(providerOperations.includes('verifyWebhook')
        || providerOperations.includes('syncCatalog')
        || providerOperations.includes('createCoupon')
        || providerOperations.includes('createPromotionCode')
        || providerOperations.includes('updatePromotionCode')
        || providerOperations.includes('listPromotionCodes')
        ? []
        : [{
            identifier: 'paymentProviderIdentity',
            value: paymentProviderIdentity,
          }]),
      ...dependencies,
    ]);
  };
  maintainedDependencies(startCheckout, ['startCheckout'], [
    { identifier: 'BillingCustomer.find', value: customers.find },
    { identifier: 'BillingCustomer.get', value: customers.get },
    { identifier: 'BillingCustomer.create', value: customers.create },
  ]);
  maintainedDependencies(syncBillingCatalog, ['syncCatalog'], []);
  maintainedDependencies(createCoupon, ['createCoupon'], []);
  maintainedDependencies(createPromotionCode, ['createPromotionCode'], []);
  maintainedDependencies(updatePromotionCode, ['updatePromotionCode'], []);
  maintainedDependencies(deactivatePromotionCode, ['updatePromotionCode'], []);
  maintainedDependencies(listPromotionCodes, ['listPromotionCodes'], []);
  maintainedDependencies(openBillingPortal, ['openPortal'], [
    { identifier: 'BillingCustomer.find', value: customers.find },
  ]);
  maintainedDependencies(
    previewSubscriptionChange,
    ['previewSubscriptionChange'],
    [{ identifier: 'Subscription.find', value: subscriptions.find }],
  );
  maintainedDependencies(
    changeSubscription,
    ['changeSubscription'],
    [{ identifier: 'Subscription.find', value: subscriptions.find }],
  );
  maintainedDependencies(
    cancelSubscription,
    ['cancelSubscription'],
    [{ identifier: 'Subscription.find', value: subscriptions.find }],
  );
  const exactDependencies = [
    { identifier: 'Subscription.get', value: subscriptions.get },
    { identifier: 'Subscription.edit', value: subscriptions.edit },
    { identifier: 'SubscriptionEffect.get', value: subscriptionEffects.get },
    { identifier: 'SubscriptionEffect.insert', value: subscriptionEffects.insert },
    { identifier: 'SubscriptionEffect.edit', value: subscriptionEffects.edit },
    { identifier: 'BillingMigrationCheckpoint.get', value: migrationCheckpoints.get },
    { identifier: 'BillingObservationAuthorization.get', value: observationAuthorizations.get },
  ];
  maintainedDependencies(changeSubscriptionExact, ['dispatchSubscriptionChange', 'observeSubscriptionChange'], exactDependencies);
  maintainedDependencies(cancelSubscriptionExact, ['dispatchSubscriptionCancellation', 'observeSubscriptionCancellation'], exactDependencies);
  maintainedDependencies(observeSubscriptionEffect, ['observeSubscriptionChange', 'observeSubscriptionCancellation'], [
    ...exactDependencies,
  ]);
  maintainedDependencies(resolveSubscriptionEffectUnknown, [], [
    ...exactDependencies,
  ]);
  // This callback's emitted source reconstructs exactStore, whose lexical
  // handles must also be runtime bindings. Preserve the maintained Billing
  // identifiers while adding the lexical aliases reached by emitted source;
  // model identity remains carried by each bound operation.
  bindApplicationCallableDependencies(replaceSubscriptionFromProvider, [
    ...exactDependencies,
    { identifier: 'subscriptions.get', value: subscriptions.get },
    { identifier: 'subscriptions.edit', value: subscriptions.edit },
    { identifier: 'subscriptionEffects.get', value: subscriptionEffects.get },
    { identifier: 'subscriptionEffects.insert', value: subscriptionEffects.insert },
    { identifier: 'subscriptionEffects.edit', value: subscriptionEffects.edit },
    { identifier: 'migrationCheckpoints.get', value: migrationCheckpoints.get },
    { identifier: 'observationAuthorizations.get', value: observationAuthorizations.get },
  ]);
  maintainedDependencies(
    resumeSubscription,
    ['resumeSubscription'],
    [{ identifier: 'Subscription.find', value: subscriptions.find }],
  );
  maintainedDependencies(reportUsage, ['reportUsage'], [
    { identifier: 'BillingCustomer.find', value: customers.find },
  ]);
  maintainedDependencies(
    verifyWebhook,
    ['verifyWebhook'],
    [],
  );

  // Customer mappings and provider events are reachable only through the
  // billing module's authenticated server-side intent functions. The
  // enclosing checkout or webhook route supplies the application decision;
  // neither raw model operation is independently browser-callable.
  customers.create.applicationPolicy();
  paymentEvents.create.applicationPolicy();

  const projectPaymentSubscriptionOptions = {
      processor: { replicas: 1, concurrency: 8 },
      retry: {
        maxAttempts: 8,
        initialDelayMs: 250,
        maxDelayMs: 30_000,
      },
    } as const;
  async function projectPaymentSubscription(created: { readonly value: { readonly payload: unknown } }): Promise<void> {
      const signedEvent = paymentProviderEventPayload(created.value.payload);
      const reconcileCurrentState = signedEvent.catalog !== undefined;
      const current = reconcileCurrentState
        ? (await subscriptions.find({ where: { principalScope: signedEvent.principalScope }, limit: 1 }))[0]
        : await subscriptions.get(signedEvent.subscriptionId);
      const event = reconcileCurrentState ? await refreshProviderSubscription(signedEvent) : signedEvent;
      if (event.id !== signedEvent.id || event.provider !== signedEvent.provider
        || event.subscriptionId !== signedEvent.subscriptionId || event.principalScope !== signedEvent.principalScope
        || event.customerId !== signedEvent.customerId || event.catalog !== signedEvent.catalog) {
        throw new Error('The provider subscription no longer matches the admitted payment event identity.');
      }
      const providerCustomer = await customers.get(event.customerId);
      if (
        providerCustomer
        && (
          providerCustomer.value.principalScope !== event.principalScope
          || providerCustomer.value.provider !== event.provider
        )
      ) {
        throw new Error(
          `Provider customer ${event.provider}/${event.customerId} is already mapped to another principal scope.`,
        );
      }
      const scopedCustomers = await customers.find({
        where: {
          principalScope: event.principalScope,
          provider: event.provider,
        },
        limit: 2,
      });
      if (scopedCustomers.length > 1) {
        throw new Error(
          `Billing customer mapping for ${event.principalScope}/${event.provider} is ambiguous.`,
        );
      }
      const scopedCustomer = scopedCustomers[0]?.value;
      if (
        scopedCustomer
        && scopedCustomer.providerCustomerId !== event.customerId
      ) {
        throw new Error(
          `Billing customer mapping for ${event.principalScope}/${event.provider} cannot change from ${scopedCustomer.providerCustomerId} to ${event.customerId} without an explicit migration.`,
        );
      }
      if (!providerCustomer && !scopedCustomer) {
        await customers.create({
          id: event.customerId,
          principalScope: event.principalScope,
          provider: event.provider,
          providerCustomerId: event.customerId,
        });
      }
      if (
        current
        && !reconcileCurrentState
        && Date.parse(current.value.providerOccurredAt)
          >= Date.parse(event.occurredAt)
      ) {
        return;
      }
      if (!current) {
        await subscriptions.create({
          id: event.subscriptionId,
          principalScope: event.principalScope,
          planId: event.plan,
          provider: event.provider,
          providerCustomerId: event.customerId,
          providerSubscriptionId: event.subscriptionId,
          migrationVersion: reconcileCurrentState ? BILLING_EXACT_MIGRATION_VERSION : 'c700-v2',
          status: billingEventSubscriptionStatus(event),
          cancelAtPeriodEnd: event.cancelAtPeriodEnd ?? false,
          periodStart: event.periodStart,
          periodEnd: event.periodEnd,
          providerOccurredAt: event.occurredAt,
        });
        return;
      }
      await replaceSubscriptionFromProvider(
        event, reconcileCurrentState ? current.value.revision : undefined, current.value.id,
      );
      return;
  }
  bindApplicationCallableDependencies(projectPaymentSubscription, [
    { identifier: 'paymentProviderEventPayload', value: paymentProviderEventPayload },
    { identifier: 'BillingCustomer.get', value: customers.get },
    { identifier: 'BillingCustomer.find', value: customers.find },
    { identifier: 'BillingCustomer.create', value: customers.create },
    { identifier: 'Subscription.get', value: subscriptions.get },
    { identifier: 'subscriptions.find', value: subscriptions.find },
    { identifier: 'Subscription.create', value: subscriptions.create },
    { identifier: 'refreshProviderSubscription', value: refreshProviderSubscription },
    { identifier: 'billingEventSubscriptionStatus', value: billingEventSubscriptionStatus },
    { identifier: 'replaceSubscriptionFromProvider', value: replaceSubscriptionFromProvider },
  ]);
  paymentEvents.on.create(projectPaymentSubscriptionOptions, projectPaymentSubscription);

  async function readSelfServiceSummary(
    options: ReadBillingSelfServiceSummaryOptions,
  ): Promise<BillingSelfServiceSummary> {
    const subscriptionRows = await subscriptions.find({
      where: { principalScope: options.principalScope },
      limit: 1,
    });
    const customerRows = await customers.find({
      where: options.provider !== undefined
        ? { principalScope: options.principalScope, provider: options.provider }
        : { principalScope: options.principalScope },
      limit: 16,
    });
    const versionIds = options.includeCatalogEntitlements === false
      ? []
      : billingRelevantQuotaVersionIds(
          options.catalog,
          options.subject,
          options.principalScope,
          options.quotaVersionId,
        );
    const capabilityCount = Math.max(
      1,
      ...options.catalog.plans.map(plan => Object.keys(plan.limits).length),
    );
    const overridePages = await Promise.all(
      versionIds.map(catalogVersionId =>
        catalogEntitlements.find({
          where: { catalogVersionId },
          limit: capabilityCount,
        }),
      ),
    );
    return projectBillingSelfServiceSummary({
      catalog: options.catalog,
      subject: options.subject,
      principalScope: options.principalScope,
      subscription: subscriptionRows[0]?.value ?? null,
      entitlementOverrides: overridePages.flat().map(row => row.value),
      customers: customerRows.map(row => ({ provider: row.value.provider })),
      ...(options.provider !== undefined ? { provider: options.provider } : {}),
      ...(options.usage !== undefined ? { usage: options.usage } : {}),
      ...(options.quotaVersionId ? { quotaVersionId: options.quotaVersionId } : {}),
    });
  }
  bindApplicationCallableDependencies(readSelfServiceSummary, [
    { identifier: 'Subscription.find', value: subscriptions.find },
    { identifier: 'BillingCustomer.find', value: customers.find },
    { identifier: 'BillingCatalogEntitlement.find', value: catalogEntitlements.find },
  ]);

  async function startSelfServiceCheckout<TPlan extends BillingPlanDefinition>(
    options: Omit<BillingSelfServiceCheckoutOptions<TPlan>, 'billing'>,
  ) {
    return startBillingSelfServiceCheckout({
      ...options,
      billing: {
        startCheckout,
        openBillingPortal,
        Subscription: subscriptions,
      },
    });
  }
  maintainedDependencies(startSelfServiceCheckout, ['startCheckout', 'openPortal'], [
    { identifier: 'BillingCustomer.find', value: customers.find },
    { identifier: 'BillingCustomer.get', value: customers.get },
    { identifier: 'BillingCustomer.create', value: customers.create },
    { identifier: 'Subscription.find', value: subscriptions.find },
  ]);

  async function openSelfServicePortal(
    options: Omit<BillingSelfServicePortalOptions, 'billing'>,
  ) {
    return openBillingSelfServicePortal({
      ...options,
      billing: {
        openBillingPortal,
      },
    });
  }
  maintainedDependencies(openSelfServicePortal, ['openPortal'], [
    { identifier: 'BillingCustomer.find', value: customers.find },
  ]);

  return {
    BillingPlan: promotedBillingModel(applicationBillingPlans),
    BillingCatalogVersion:
      promotedBillingModel(applicationBillingCatalogVersions),
    BillingCatalogPrice:
      promotedBillingModel(applicationBillingCatalogPrices),
    BillingCatalogEntitlement: catalogEntitlements,
    BillingMeter: promotedBillingModel(applicationBillingMeters),
    BillingCustomer: customers,
    Subscription: subscriptions,
    BillingMigrationCheckpoint: migrationCheckpoints,
    BillingObservationAuthorization: observationAuthorizations,
    BillingSubscriptionItem:
      promotedBillingModel(applicationBillingSubscriptionItems),
    BillingUsageLedgerEntry:
      promotedBillingModel(applicationBillingUsageLedger),
    PaymentEvent: paymentEvents,
    startCheckout,
    startSelfServiceCheckout,
    syncBillingCatalog,
    createCoupon,
    createPromotionCode,
    updatePromotionCode,
    deactivatePromotionCode,
    listPromotionCodes,
    openBillingPortal,
    openSelfServicePortal,
    readSelfServiceSummary,
    previewSubscriptionChange,
    changeSubscription,
    changeSubscriptionExact,
    cancelSubscription,
    cancelSubscriptionExact,
    observeSubscriptionEffect,
    resolveSubscriptionEffectUnknown,
    resumeSubscription,
    reportUsage,
    verifyWebhook,
    recordPaymentEvent,
    payments: binding,
  };
}

function promotedBillingModel<TTable extends AnyPgTable>(
  table: TTable,
): ApplicationRelationalModel<TTable> {
  // app.include() promotes this exact declared Drizzle value before setup.
  // typecast: retain the model operations and lifecycle facet on that value.
  return table as ApplicationRelationalModel<TTable>;
}

function paymentProviderEventPayload(value: unknown): PaymentProviderEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Payment event payload must be an object.');
  }
  const required = (
    field:
      | 'provider'
      | 'id'
      | 'customerId'
      | 'subscriptionId'
      | 'principalScope'
      | 'plan'
      | 'status'
      | 'occurredAt'
      | 'periodStart'
      | 'periodEnd'
      | 'rawType',
  ): string => {
    const candidate = Reflect.get(value, field);
    if (typeof candidate !== 'string' || !candidate) {
      throw new Error(`Payment event payload ${field} must be a non-empty string.`);
    }
    return candidate;
  };
  const status = required('status');
  if (status !== 'active' && status !== 'pastDue' && status !== 'cancelled') {
    throw new Error(`Payment event payload status ${JSON.stringify(status)} is unsupported.`);
  }
  const catalog = Reflect.get(value, 'catalog');
  const cancelAtPeriodEnd = Reflect.get(value, 'cancelAtPeriodEnd');
  return {
    provider: required('provider'),
    id: required('id'),
    customerId: required('customerId'),
    subscriptionId: required('subscriptionId'),
    principalScope: required('principalScope'),
    plan: required('plan'),
    status,
    occurredAt: required('occurredAt'),
    periodStart: required('periodStart'),
    periodEnd: required('periodEnd'),
    rawType: required('rawType'),
    ...(typeof catalog === 'string' ? { catalog } : {}),
    ...(typeof cancelAtPeriodEnd === 'boolean' ? { cancelAtPeriodEnd } : {}),
  };
}

/** Select one canonical billing module on a qualified payment provider. */
export function billingWithProvider(
  provider: ReturnType<typeof PaymentProvider.named> = PaymentProvider.named('primary'),
) {
  return module('billing', { schema: applicationBillingSchema }, application =>
    installBilling(application, provider));
}

export const billing = billingWithProvider();

function billingEventSubscriptionStatus(event: PaymentProviderEvent): 'active' | 'cancelled' | 'past_due' {
  return event.status === 'pastDue' ? 'past_due' : event.status;
}

export interface SubscriptionProjectionState {
  readonly providerEventId: string;
  readonly providerOccurredAt: string;
  readonly principalScope: string;
  readonly plan: string;
  readonly status: PaymentProviderEvent['status'];
  readonly periodStart: string;
  readonly periodEnd: string;
}

/**
 * Deterministic idempotency/out-of-order reducer used by payment-event
 * processors before updating canonical subscription and entitlement state.
 */
export function projectSubscriptionEvent(
  current: SubscriptionProjectionState | undefined,
  event: PaymentProviderEvent,
): SubscriptionProjectionState {
  if (
    current
    && (
      current.providerEventId === event.id
      || Date.parse(current.providerOccurredAt) > Date.parse(event.occurredAt)
    )
  ) {
    return current;
  }
  return Object.freeze({
    providerEventId: event.id,
    providerOccurredAt: event.occurredAt,
    principalScope: event.principalScope,
    plan: event.plan,
    status: event.status,
    periodStart: event.periodStart,
    periodEnd: event.periodEnd,
  });
}

function canonicalBillingValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalBillingValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => [key, canonicalBillingValue(Reflect.get(value, key))]),
  );
}

function assertBillingSubscriptionEffectIntent(
  expected: BillingSubscriptionTarget,
  intentId: string,
  expectedRevision: string,
  actual: Readonly<Record<string, unknown>>,
  payloadDigest: string,
  operation: string,
): void {
  if (String(Reflect.get(actual, 'operation') ?? '') !== operation
    || String(Reflect.get(actual, 'payloadDigest') ?? '') !== payloadDigest
    || String(Reflect.get(actual, 'intentId') ?? '') !== intentId
    || String(Reflect.get(actual, 'expectedRevision') ?? '') !== expectedRevision
    || String(Reflect.get(actual, 'identityVersion') ?? '') !== BILLING_EXACT_INTENT_IDENTITY_VERSION
    || (['subscriptionId', 'principalScope', 'provider', 'providerSubscriptionId', 'generation'] as const)
      .some(field => String(Reflect.get(actual, field) ?? '') !== expected[field])) {
    throw new Error('Billing subscription effect identity conflicts with an existing effect.');
  }
}

export function assertCurrentBillingObservationAuthorization(
  effectId: string,
  target: BillingSubscriptionTarget,
  supplied: BillingSubscriptionEffectObservationAuthorization,
  current: Readonly<Record<string, unknown>> | undefined,
): void {
  if (!current || Reflect.get(current, 'active') !== true) {
    throw new Error('Billing subscription effect observation authority is absent or inactive.');
  }
  const exact: Readonly<Record<string, string>> = {
    id: supplied.authorityId,
    principalId: supplied.principalId,
    principalScope: target.principalScope,
    scope: BILLING_OBSERVATION_SCOPE,
    authorizationVersion: supplied.authorizationVersion,
    signature: supplied.signature,
    expiresAt: supplied.expiresAt,
    effectId,
    subscriptionId: target.subscriptionId,
    provider: target.provider,
    providerSubscriptionId: target.providerSubscriptionId,
    generation: target.generation,
  };
  if (supplied.effectId !== effectId
    || supplied.principalScope !== target.principalScope
    || supplied.scope !== BILLING_OBSERVATION_SCOPE
    || (['subscriptionId', 'principalScope', 'provider', 'providerSubscriptionId', 'generation'] as const)
      .some(field => supplied.target[field] !== target[field])) {
    throw new Error('Billing subscription effect observation authority does not bind the requested effect and target.');
  }
  for (const [field, expected] of Object.entries(exact)) {
    if (!expected || String(Reflect.get(current, field) ?? '') !== expected) {
      throw new Error(`Billing subscription effect observation authority ${field} is stale or mismatched.`);
    }
  }
  const expiresAt = Date.parse(String(Reflect.get(current, 'expiresAt') ?? ''));
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new Error('Billing subscription effect observation authority is expired.');
  }
}

function billingSubscriptionEffectObservation(
  value: Readonly<Record<string, unknown>>,
): BillingSubscriptionEffectObservation {
  const state = String(Reflect.get(value, 'state') ?? '');
  if (!['pending', 'unknown', 'applied', 'denied', 'conflict', 'failed'].includes(state)) {
    throw new Error('Billing subscription effect has an invalid state.');
  }
  const operation = String(Reflect.get(value, 'operation') ?? '');
  if (operation !== 'change' && operation !== 'cancel') throw new Error('Billing subscription effect has an invalid operation.');
  const dispatchState = String(Reflect.get(value, 'dispatchState') ?? '');
  if (!['reserved', 'dispatch_started', 'provider_outcome'].includes(dispatchState)) throw new Error('Billing subscription effect has invalid dispatch knowledge.');
  return {
    effectId: String(Reflect.get(value, 'id')),
    ...(typeof Reflect.get(value, 'intentId') === 'string' ? { intentId: Reflect.get(value, 'intentId') as string } : {}),
    ...(typeof Reflect.get(value, 'expectedRevision') === 'string' ? { expectedRevision: Reflect.get(value, 'expectedRevision') as string } : {}),
    operation,
    state: state as BillingSubscriptionEffectState,
    dispatchState: dispatchState as BillingSubscriptionEffectDispatchState,
    target: {
      subscriptionId: String(Reflect.get(value, 'subscriptionId')),
      principalScope: String(Reflect.get(value, 'principalScope')),
      provider: String(Reflect.get(value, 'provider')),
      providerSubscriptionId: String(Reflect.get(value, 'providerSubscriptionId')),
      generation: String(Reflect.get(value, 'generation')),
    },
    ...(typeof Reflect.get(value, 'providerReference') === 'string' ? { providerReference: Reflect.get(value, 'providerReference') as string } : {}),
    ...(typeof Reflect.get(value, 'effectiveAt') === 'string' ? { effectiveAt: Reflect.get(value, 'effectiveAt') as string } : {}),
    ...(typeof Reflect.get(value, 'error') === 'string' ? { error: Reflect.get(value, 'error') as string } : {}),
    ...(Reflect.get(value, 'resolution') === 'authorized_no_replay' ? { resolution: 'authorized_no_replay' as const } : {}),
    ...(typeof Reflect.get(value, 'resolvedAt') === 'string' ? { resolvedAt: Reflect.get(value, 'resolvedAt') as string } : {}),
    ...(typeof Reflect.get(value, 'resolvedAuthorityId') === 'string' ? { resolvedAuthorityId: Reflect.get(value, 'resolvedAuthorityId') as string } : {}),
  };
}

function billingClaimFromSubscription(value: Readonly<Record<string, unknown>>): BillingEffectClaim | undefined {
  const effectId = String(Reflect.get(value, 'effectClaimId') ?? '');
  const owner = String(Reflect.get(value, 'effectClaimOwner') ?? '');
  const epoch = Number(Reflect.get(value, 'effectClaimEpoch') ?? 0);
  const leaseExpiresAt = String(Reflect.get(value, 'effectClaimLeaseExpiresAt') ?? '');
  return effectId && owner && Number.isSafeInteger(epoch) && epoch > 0 && Number.isFinite(Date.parse(leaseExpiresAt))
    ? { effectId, owner, epoch, leaseExpiresAt, recovering: true }
    : undefined;
}
