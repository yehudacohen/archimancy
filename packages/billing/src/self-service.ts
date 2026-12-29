import { createHash } from 'node:crypto';
import type { ApplicationDatabaseClient } from '@archimancy/archimancy';
import { ApplicationRequestError } from '@archimancy/core';
import { and, eq, inArray } from 'drizzle-orm';
import type {
  ApplicationPaymentProvider,
  BillingCheckoutInput,
  BillingPortalInput,
  PaymentCheckout,
  PaymentMode,
  PaymentPortal,
} from './index.js';
import {
  type BillingCatalogRecurringPrice,
  type BillingCheckoutPromotion,
  type BillingPlanCatalog,
  type BillingPlanDefinition,
  billingCatalogRecurringPrices,
  billingPlanCheckoutItems,
  billingPlanCheckoutPromotion,
  effectiveBillingPlan,
} from './plan-catalog.js';
import {
  applicationBillingCatalogEntitlements,
  applicationBillingCustomers,
  applicationSubscriptions,
} from './schema.js';

const DISABLED_PROVIDERS = new Set(['disabled', 'billing-disabled']);

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export interface BillingReturnPathOptions {
  /** Allowlisted relative application paths (each must start with '/' and not '//'). */
  readonly allowedPaths?: readonly string[];
  /**
   * Safe fallback path returned when a requested path is rejected.
   * When omitted, rejected paths fail closed with ApplicationRequestError(422, 'billing_return_path_invalid').
   */
  readonly defaultPath?: string;
  /** Allow query parameters on matched relative paths (default: false). */
  readonly allowSearch?: boolean;
}

export interface BillingReturnUrlOptions extends BillingReturnPathOptions {
  /** Absolute HTTP(S) origin (e.g. 'https://app.example.com') without path, query, fragment, or credentials. */
  readonly returnOrigin: string;
}

function parseBillingReturnOrigin(returnOrigin: string): URL {
  if (typeof returnOrigin !== 'string' || !returnOrigin.trim() || hasControlCharacters(returnOrigin)) {
    throw new Error('Billing returnOrigin must be an absolute HTTP(S) origin without path, query, fragment, or credentials.');
  }
  let parsed: URL;
  try {
    parsed = new URL(returnOrigin);
  } catch {
    throw new Error('Billing returnOrigin must be an absolute HTTP(S) origin without path, query, fragment, or credentials.');
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    || parsed.username !== ''
    || parsed.password !== ''
    || (parsed.pathname !== '/' && parsed.pathname !== '')
    || parsed.search !== ''
    || parsed.hash !== ''
  ) {
    throw new Error('Billing returnOrigin must be an absolute HTTP(S) origin without path, query, fragment, or credentials.');
  }
  return parsed;
}

function isSafeRelativeBillingPath(candidate: string, allowSearch: boolean): boolean {
  if (
    typeof candidate !== 'string'
    || candidate.length === 0
    || !candidate.startsWith('/')
    || candidate.startsWith('//')
    || candidate.includes('\\')
    || hasControlCharacters(candidate)
    || candidate.includes('#')
  ) {
    return false;
  }
  const queryIndex = candidate.indexOf('?');
  if (queryIndex !== -1 && !allowSearch) {
    return false;
  }
  const pathname = queryIndex === -1 ? candidate : candidate.slice(0, queryIndex);
  const segments = pathname.split('/');
  if (segments.some(segment => segment === '..' || segment === '.')) {
    return false;
  }
  try {
    const synthetic = new URL(candidate, 'https://billing-return.invalid');
    if (synthetic.origin !== 'https://billing-return.invalid') return false;
    if (synthetic.pathname !== pathname) return false;
  } catch {
    return false;
  }
  return true;
}

function validateConfiguredPath(value: string, label: string): string {
  if (!isSafeRelativeBillingPath(value, false)) {
    throw new Error(`Billing ${label} must be a normalized relative path starting with '/'.`);
  }
  return value;
}

function rejectOrFallbackPath(defaultPath: string | undefined): string {
  if (defaultPath !== undefined) return defaultPath;
  throw new ApplicationRequestError(422, 'billing_return_path_invalid');
}

/**
 * Validate a browser-supplied billing return path against open-redirect vectors
 * (foreign origins, protocol-relative URLs, backslashes, control characters,
 * traversal segments) and optional allowlisted paths.
 */
export function resolveBillingReturnPath(
  requested: string,
  options: BillingReturnPathOptions = {},
): string {
  const allowSearch = options.allowSearch === true;
  const defaultPath = options.defaultPath === undefined
    ? undefined
    : validateConfiguredPath(options.defaultPath, 'defaultPath');
  const allowedPaths = options.allowedPaths?.map(path => validateConfiguredPath(path, 'allowedPaths entry'));

  if (typeof requested !== 'string' || !isSafeRelativeBillingPath(requested, allowSearch)) {
    return rejectOrFallbackPath(defaultPath);
  }
  const queryIndex = requested.indexOf('?');
  const pathname = queryIndex === -1 ? requested : requested.slice(0, queryIndex);
  if (allowedPaths && !allowedPaths.includes(pathname)) {
    return rejectOrFallbackPath(defaultPath);
  }
  return requested;
}

/**
 * Resolve a browser-supplied return path (or same-origin URL) to an absolute
 * HTTP(S) URL pinned strictly to `options.returnOrigin`.
 */
export function resolveBillingReturnUrl(
  requested: string,
  options: BillingReturnUrlOptions,
): string {
  const origin = parseBillingReturnOrigin(options.returnOrigin);
  const defaultPath = options.defaultPath === undefined
    ? undefined
    : validateConfiguredPath(options.defaultPath, 'defaultPath');
  const pathOptions: BillingReturnPathOptions = {
    ...(options.allowedPaths ? { allowedPaths: options.allowedPaths } : {}),
    ...(defaultPath !== undefined ? { defaultPath } : {}),
    ...(options.allowSearch !== undefined ? { allowSearch: options.allowSearch } : {}),
  };

  let relativeCandidate = requested;
  if (typeof requested === 'string' && /^https?:\/\//iu.test(requested)) {
    if (hasControlCharacters(requested) || requested.includes('\\')) {
      return new URL(rejectOrFallbackPath(defaultPath), origin).href;
    }
    try {
      const parsed = new URL(requested);
      if (parsed.origin !== origin.origin || parsed.username !== '' || parsed.password !== '') {
        return new URL(rejectOrFallbackPath(defaultPath), origin).href;
      }
      relativeCandidate = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return new URL(rejectOrFallbackPath(defaultPath), origin).href;
    }
  }

  const safePath = resolveBillingReturnPath(relativeCandidate, pathOptions);
  const resolved = new URL(safePath, origin);
  if (resolved.origin !== origin.origin) {
    throw new ApplicationRequestError(422, 'billing_return_path_invalid');
  }
  return resolved.href;
}

/**
 * Wrap any payment provider so checkout and portal return paths are validated
 * and resolved against one configured origin before entering the adapter.
 */
export function withPaymentReturnOrigin(
  provider: ApplicationPaymentProvider,
  options: string | BillingReturnUrlOptions,
): ApplicationPaymentProvider {
  const normalized: BillingReturnUrlOptions = typeof options === 'string'
    ? { returnOrigin: options }
    : options;
  parseBillingReturnOrigin(normalized.returnOrigin);
  if (normalized.defaultPath !== undefined) {
    validateConfiguredPath(normalized.defaultPath, 'defaultPath');
  }
  if (normalized.allowedPaths) {
    for (const path of normalized.allowedPaths) {
      validateConfiguredPath(path, 'allowedPaths entry');
    }
  }

  const {
    identity,
    syncCatalog,
    createCoupon,
    createPromotionCode,
    updatePromotionCode,
    listPromotionCodes,
    previewSubscriptionChange,
    changeSubscription,
    cancelSubscription,
    dispatchSubscriptionChange,
    dispatchSubscriptionCancellation,
    observeSubscriptionChange,
    observeSubscriptionCancellation,
    resumeSubscription,
    reportUsage,
    verifyWebhook,
    refreshWebhookSubscription,
  } = provider;

  const wrapped: ApplicationPaymentProvider = {
    provider: provider.provider,
    kind: provider.kind,
    mode: provider.mode,
    capabilities: provider.capabilities,
    ...(identity ? { identity: () => identity.call(provider) } : {}),
    async startCheckout(input) {
      return provider.startCheckout({
        ...input,
        returnTo: resolveBillingReturnUrl(input.returnTo, normalized),
      });
    },
    async openPortal(input) {
      return provider.openPortal({
        ...input,
        returnTo: resolveBillingReturnUrl(input.returnTo, normalized),
      });
    },
    ...(syncCatalog ? { syncCatalog: input => syncCatalog.call(provider, input) } : {}),
    ...(createCoupon ? { createCoupon: input => createCoupon.call(provider, input) } : {}),
    ...(createPromotionCode ? { createPromotionCode: input => createPromotionCode.call(provider, input) } : {}),
    ...(updatePromotionCode ? { updatePromotionCode: input => updatePromotionCode.call(provider, input) } : {}),
    ...(listPromotionCodes ? { listPromotionCodes: input => listPromotionCodes.call(provider, input) } : {}),
    ...(previewSubscriptionChange ? { previewSubscriptionChange: input => previewSubscriptionChange.call(provider, input) } : {}),
    ...(changeSubscription ? { changeSubscription: input => changeSubscription.call(provider, input) } : {}),
    ...(cancelSubscription ? { cancelSubscription: input => cancelSubscription.call(provider, input) } : {}),
    ...(dispatchSubscriptionChange ? { dispatchSubscriptionChange: input => dispatchSubscriptionChange.call(provider, input) } : {}),
    ...(dispatchSubscriptionCancellation ? { dispatchSubscriptionCancellation: input => dispatchSubscriptionCancellation.call(provider, input) } : {}),
    ...(observeSubscriptionChange ? { observeSubscriptionChange: input => observeSubscriptionChange.call(provider, input) } : {}),
    ...(observeSubscriptionCancellation ? { observeSubscriptionCancellation: input => observeSubscriptionCancellation.call(provider, input) } : {}),
    ...(resumeSubscription ? { resumeSubscription: input => resumeSubscription.call(provider, input) } : {}),
    ...(reportUsage ? { reportUsage: input => reportUsage.call(provider, input) } : {}),
    ...(verifyWebhook ? { verifyWebhook: input => verifyWebhook.call(provider, input) } : {}),
    ...(refreshWebhookSubscription ? { refreshWebhookSubscription: event => refreshWebhookSubscription.call(provider, event) } : {}),
  };
  return Object.freeze(wrapped);
}

export interface BillingCatalogEntitlementOverrideRow {
  readonly catalogVersionId: string;
  readonly capability: string;
  readonly enabled: boolean;
  readonly quantityLimit: number | null;
}

export interface BillingSelfServiceSubscriptionRecord {
  readonly planId: string;
  readonly status: string;
  readonly provider?: string;
  readonly cancelAtPeriodEnd?: boolean;
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

export interface BillingSelfServiceQuotaUsage {
  readonly capability: string;
  readonly limit: number | null;
  readonly used?: number;
  readonly remaining?: number | null;
  readonly exceeded?: boolean;
}

export interface BillingSelfServiceSubscription {
  readonly planId: string;
  readonly status: string;
  readonly provider: string;
  readonly cancelAtPeriodEnd: boolean;
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

export interface BillingSelfServiceUpgrade {
  readonly planId: string;
  readonly name: string;
}

export interface BillingSelfServiceSummary {
  readonly planId: string;
  readonly name: string;
  readonly subject: string;
  readonly isPaid: boolean;
  readonly plan: BillingPlanDefinition;
  readonly limits: Readonly<Record<string, number | null>>;
  readonly features: Readonly<Record<string, boolean>>;
  readonly quotas: readonly BillingSelfServiceQuotaUsage[];
  readonly subscription: BillingSelfServiceSubscription | null;
  readonly hasBillingCustomer: boolean;
  readonly availableUpgrades: readonly BillingSelfServiceUpgrade[];
}

export interface BillingPublicCatalogPlan {
  readonly planId: string;
  readonly name: string;
  readonly subject: string;
  readonly isPaid: boolean;
  readonly plan: BillingPlanDefinition;
  readonly limits: Readonly<Record<string, number | null>>;
  readonly features: Readonly<Record<string, boolean>>;
  readonly recurringPrices: readonly BillingCatalogRecurringPrice[];
  readonly activePromotions: readonly BillingCheckoutPromotion[];
}

export type BillingQuotaVersionResolver = (planId: string, principalScope?: string) => string;

/** Stable `catalogVersionId` key for plan-level and principal-scope quota overrides. */
export function billingPlanQuotaVersionId(
  catalog: Pick<BillingPlanCatalog, 'namespace'>,
  planId: string,
  principalScope?: string,
): string {
  const base = `${catalog.namespace}:quotas:v1:${planId}`;
  return principalScope === undefined
    ? base
    : `${base}:scope:${createHash('sha256').update(principalScope).digest('hex')}`;
}

/** Collect every plan-level and optional principal-scope quota override version ID. */
export function billingRelevantQuotaVersionIds(
  catalog: BillingPlanCatalog,
  subject: string,
  principalScope?: string,
  quotaVersionId: BillingQuotaVersionResolver = (planId, scope) => billingPlanQuotaVersionId(catalog, planId, scope),
): readonly string[] {
  const ids = new Set<string>();
  for (const plan of catalog.plans) {
    ids.add(quotaVersionId(plan.id));
    if (principalScope !== undefined && plan.subject === subject) {
      ids.add(quotaVersionId(plan.id, principalScope));
    }
  }
  return [...ids];
}

function applyEntitlementOverrideRows<TLimits extends Readonly<Record<string, number | null>>>(
  limits: TLimits,
  rows: readonly BillingCatalogEntitlementOverrideRow[],
  versionId: string,
): TLimits {
  const adjusted: Record<string, number | null> = { ...limits };
  for (const row of rows) {
    if (!row.enabled || row.catalogVersionId !== versionId) continue;
    if (!Object.hasOwn(limits, row.capability)) continue;
    if (row.quantityLimit !== null && (!Number.isSafeInteger(row.quantityLimit) || row.quantityLimit < 0)) {
      throw new Error(`Billing catalog entitlement ${row.capability} has an invalid quantity limit.`);
    }
    adjusted[row.capability] = row.quantityLimit;
  }
  // typecast: only existing own keys of `limits` are updated with validated `number | null` quantities, preserving the exact `TLimits` keyset.
  return Object.freeze(adjusted) as TLimits;
}

/** Apply plan-level and optional principal-scope `BillingCatalogEntitlement` overrides to a catalog. */
export function applyBillingCatalogEntitlementOverrides<
  TPlan extends BillingPlanDefinition = BillingPlanDefinition,
>(
  catalog: BillingPlanCatalog<TPlan>,
  rows: readonly BillingCatalogEntitlementOverrideRow[],
  options: {
    readonly subject?: string;
    readonly principalScope?: string;
    readonly quotaVersionId?: BillingQuotaVersionResolver;
  } = {},
): BillingPlanCatalog<TPlan> {
  const resolveVersionId = options.quotaVersionId
    ?? ((planId: string, scope?: string) => billingPlanQuotaVersionId(catalog, planId, scope));
  return {
    ...catalog,
    plans: catalog.plans.map(plan => {
      const planDefaults = applyEntitlementOverrideRows(plan.limits, rows, resolveVersionId(plan.id));
      const limits = options.principalScope !== undefined
        && (options.subject === undefined || plan.subject === options.subject)
        ? applyEntitlementOverrideRows(planDefaults, rows, resolveVersionId(plan.id, options.principalScope))
        : planDefaults;
      return { ...plan, limits };
    }),
  };
}

export interface ProjectBillingSelfServiceSummaryInput {
  readonly catalog: BillingPlanCatalog;
  readonly subject: string;
  readonly principalScope?: string;
  readonly subscription?: BillingSelfServiceSubscriptionRecord | null;
  readonly entitlementOverrides?: readonly BillingCatalogEntitlementOverrideRow[];
  readonly customers?: readonly { readonly provider: string }[];
  /** Optional explicit provider filter for `hasBillingCustomer`; defaults to any active non-disabled provider. */
  readonly provider?: string;
  /** Optional current capability usage counts used to compute remaining quota and exceeded state. */
  readonly usage?: Readonly<Record<string, number>>;
  readonly quotaVersionId?: BillingQuotaVersionResolver;
}

/**
 * Pure projection of a principal's self-service billing summary (current plan,
 * effective limits/quotas, optional quota usage, browser-safe subscription state,
 * provider-agnostic customer presence, and available upgrades).
 */
export function projectBillingSelfServiceSummary(
  input: ProjectBillingSelfServiceSummaryInput,
): BillingSelfServiceSummary {
  const adjustedCatalog = applyBillingCatalogEntitlementOverrides(
    input.catalog,
    input.entitlementOverrides ?? [],
    {
      subject: input.subject,
      ...(input.principalScope !== undefined ? { principalScope: input.principalScope } : {}),
      ...(input.quotaVersionId ? { quotaVersionId: input.quotaVersionId } : {}),
    },
  );
  const plan = effectiveBillingPlan(adjustedCatalog, input.subject, input.subscription ?? undefined);
  const usage = input.usage;
  const quotas: BillingSelfServiceQuotaUsage[] = Object.entries(plan.limits).map(([capability, limit]) => {
    const used = usage && Object.hasOwn(usage, capability) ? usage[capability] : undefined;
    if (used === undefined) {
      return { capability, limit };
    }
    if (!Number.isSafeInteger(used) || used < 0) {
      throw new Error(`Billing self-service usage for ${capability} must be a non-negative integer.`);
    }
    const remaining = limit === null ? null : Math.max(0, limit - used);
    return {
      capability,
      limit,
      used,
      remaining,
      exceeded: limit !== null && used > limit,
    };
  });

  const hasBillingCustomer = (input.customers ?? []).some(customer => {
    const provider = customer.provider.trim();
    if (!provider) return false;
    if (input.provider !== undefined) return provider === input.provider;
    return !DISABLED_PROVIDERS.has(provider);
  });

  const currentRank = adjustedCatalog.plans.findIndex(candidate => candidate.id === plan.id);
  const availableUpgrades: BillingSelfServiceUpgrade[] = adjustedCatalog.plans
    .slice(currentRank + 1)
    .filter(candidate => candidate.subject === input.subject && candidate.price !== null)
    .map(candidate => ({ planId: candidate.id, name: candidate.name }));

  const subscription: BillingSelfServiceSubscription | null = input.subscription
    ? {
        planId: input.subscription.planId,
        status: input.subscription.status,
        provider: input.subscription.provider ?? 'unknown',
        cancelAtPeriodEnd: input.subscription.cancelAtPeriodEnd === true,
        ...(input.subscription.periodStart ? { periodStart: input.subscription.periodStart } : {}),
        ...(input.subscription.periodEnd ? { periodEnd: input.subscription.periodEnd } : {}),
      }
    : null;

  return {
    planId: plan.id,
    name: plan.name,
    subject: input.subject,
    isPaid: plan.price !== null,
    plan,
    limits: plan.limits,
    features: plan.features,
    quotas,
    subscription,
    hasBillingCustomer,
    availableUpgrades,
  };
}

export type BillingSelfServiceDatabaseClient = Pick<ApplicationDatabaseClient<Record<string, never>>, 'select'>;

export interface ReadBillingSelfServiceSummaryOptions {
  readonly catalog: BillingPlanCatalog;
  readonly principalScope: string;
  readonly subject: string;
  /** Optional explicit provider filter for `hasBillingCustomer`; defaults to any active non-disabled provider. */
  readonly provider?: string;
  /** Optional current capability usage counts used to compute remaining quota and exceeded state. */
  readonly usage?: Readonly<Record<string, number>>;
  /** Whether to query `archimancy_billing_catalog_entitlements` for quota overrides (default: true). */
  readonly includeCatalogEntitlements?: boolean;
  readonly quotaVersionId?: BillingQuotaVersionResolver;
}

/**
 * Provider-agnostic Drizzle read helper for `Model.view(...)` self-service plan,
 * entitlement quota, and billing-customer presence queries. Never returns raw
 * provider customer or subscription identifiers.
 */
export async function readBillingSelfServiceSummary(
  db: BillingSelfServiceDatabaseClient,
  options: ReadBillingSelfServiceSummaryOptions,
): Promise<BillingSelfServiceSummary> {
  const subscriptionRows = await db
    .select({
      planId: applicationSubscriptions.planId,
      status: applicationSubscriptions.status,
      provider: applicationSubscriptions.provider,
      cancelAtPeriodEnd: applicationSubscriptions.cancelAtPeriodEnd,
      periodStart: applicationSubscriptions.periodStart,
      periodEnd: applicationSubscriptions.periodEnd,
    })
    .from(applicationSubscriptions)
    .where(eq(applicationSubscriptions.principalScope, options.principalScope))
    .limit(1);

  const customerWhere = options.provider !== undefined
    ? and(
        eq(applicationBillingCustomers.principalScope, options.principalScope),
        eq(applicationBillingCustomers.provider, options.provider),
      )
    : eq(applicationBillingCustomers.principalScope, options.principalScope);
  const customers = await db
    .select({ provider: applicationBillingCustomers.provider })
    .from(applicationBillingCustomers)
    .where(customerWhere)
    .limit(16);

  const versionIds = options.includeCatalogEntitlements === false
    ? []
    : billingRelevantQuotaVersionIds(
        options.catalog,
        options.subject,
        options.principalScope,
        options.quotaVersionId,
      );
  const entitlementOverrides = versionIds.length > 0
    ? await db
        .select({
          catalogVersionId: applicationBillingCatalogEntitlements.catalogVersionId,
          capability: applicationBillingCatalogEntitlements.capability,
          enabled: applicationBillingCatalogEntitlements.enabled,
          quantityLimit: applicationBillingCatalogEntitlements.quantityLimit,
        })
        .from(applicationBillingCatalogEntitlements)
        .where(inArray(applicationBillingCatalogEntitlements.catalogVersionId, [...versionIds]))
    : [];

  return projectBillingSelfServiceSummary({
    catalog: options.catalog,
    subject: options.subject,
    principalScope: options.principalScope,
    subscription: subscriptionRows[0] ?? null,
    entitlementOverrides,
    customers,
    ...(options.provider !== undefined ? { provider: options.provider } : {}),
    ...(options.usage !== undefined ? { usage: options.usage } : {}),
    ...(options.quotaVersionId ? { quotaVersionId: options.quotaVersionId } : {}),
  });
}

export interface ReadBillingPublicCatalogOptions {
  readonly catalog: BillingPlanCatalog;
  /** Optional subject filter (e.g. 'account' or 'workspace'). */
  readonly subject?: string;
  /** Whether to merge plan-level `archimancy_billing_catalog_entitlements` overrides (default: true). */
  readonly includeCatalogEntitlements?: boolean;
  readonly quotaVersionId?: BillingQuotaVersionResolver;
  readonly now?: Date;
}

/**
 * Browser-safe published catalog read combining declared plan metadata,
 * persisted plan-level entitlement quota overrides, recurring prices, and
 * currently active promotions.
 */
export async function readBillingPublicCatalog(
  db: BillingSelfServiceDatabaseClient,
  options: ReadBillingPublicCatalogOptions,
): Promise<readonly BillingPublicCatalogPlan[]> {
  const resolveVersionId = options.quotaVersionId
    ?? ((planId: string, scope?: string) => billingPlanQuotaVersionId(options.catalog, planId, scope));
  const versionIds = options.includeCatalogEntitlements === false
    ? []
    : options.catalog.plans.map(plan => resolveVersionId(plan.id));
  const entitlementOverrides = versionIds.length > 0
    ? await db
        .select({
          catalogVersionId: applicationBillingCatalogEntitlements.catalogVersionId,
          capability: applicationBillingCatalogEntitlements.capability,
          enabled: applicationBillingCatalogEntitlements.enabled,
          quantityLimit: applicationBillingCatalogEntitlements.quantityLimit,
        })
        .from(applicationBillingCatalogEntitlements)
        .where(inArray(applicationBillingCatalogEntitlements.catalogVersionId, versionIds))
    : [];

  const adjusted = applyBillingCatalogEntitlementOverrides(options.catalog, entitlementOverrides, {
    quotaVersionId: resolveVersionId,
  });
  const recurringPrices = billingCatalogRecurringPrices(adjusted);
  const at = options.now ?? new Date();

  return adjusted.plans
    .filter(plan => options.subject === undefined || plan.subject === options.subject)
    .map(plan => {
      const planPrices = recurringPrices.filter(price => price.planId === plan.id);
      const activePromotions: BillingCheckoutPromotion[] = [];
      for (const interval of ['month', 'year'] as const) {
        const promo = billingPlanCheckoutPromotion(adjusted, plan.id, interval, at);
        if (promo) activePromotions.push(promo);
      }
      return {
        planId: plan.id,
        name: plan.name,
        subject: plan.subject,
        isPaid: plan.price !== null,
        plan,
        limits: plan.limits,
        features: plan.features,
        recurringPrices: planPrices,
        activePromotions,
      };
    });
}

export interface BillingSelfServiceRedirectResult {
  readonly url: string;
  readonly provider: string;
  readonly mode: PaymentMode;
  readonly kind: 'checkout' | 'portal';
}

export interface BillingSelfServiceCheckoutRequest {
  readonly intentId: string;
  readonly plan: string;
  readonly returnTo: string;
}

export interface BillingSelfServicePortalRequest {
  readonly intentId: string;
  readonly returnTo: string;
}

export interface BillingSelfServiceOperations {
  startCheckout(input: BillingCheckoutInput): Promise<PaymentCheckout>;
  openBillingPortal(input: BillingPortalInput): Promise<PaymentPortal>;
  readonly Subscription?: {
    find(input: {
      readonly where: { readonly principalScope: string };
      readonly limit: number;
    }): Promise<readonly { readonly value: { readonly planId: string; readonly status: string } }[]>;
  };
}

export interface BillingSelfServiceCheckoutOptions<TPlan extends BillingPlanDefinition = BillingPlanDefinition> {
  readonly billing: BillingSelfServiceOperations;
  readonly catalog: BillingPlanCatalog<TPlan>;
  readonly principalScope: string;
  readonly subject: string;
  readonly request: BillingSelfServiceCheckoutRequest;
  /** Optional explicit idempotency key (defaults to `request.intentId`). */
  readonly idempotencyKey?: string;
  /** Safe return path or return origin validation policy (defaults to rejecting open redirects). */
  readonly returnPolicy?: BillingReturnPathOptions | BillingReturnUrlOptions;
  /** Optional pre-read current subscription; skips querying `billing.Subscription` when supplied. */
  readonly currentSubscription?: { readonly planId: string; readonly status: string } | null;
  /** Optional seat count resolver invoked only when creating a new checkout (defaults to 1). */
  readonly resolveSeats?: (plan: TPlan) => number | Promise<number>;
  /** Optional clock used for active promotion window evaluation (defaults to `() => new Date()`). */
  readonly now?: () => Date;
  /** Redirect principals already on a paid plan to the billing portal instead of starting a new checkout (default: true). */
  readonly redirectPaidToPortal?: boolean;
  /** Runtime provider promotion code ID applied directly to Checkout. Overrides automatic catalog promotion selection and is mutually exclusive with `allowPromotionCodes`. */
  readonly promotionCodeId?: string;
  /** When true, lets customers enter an active promotion code directly at Checkout. Overrides automatic catalog promotion selection and is mutually exclusive with `promotionCodeId`. */
  readonly allowPromotionCodes?: boolean;
}

export interface BillingSelfServicePortalOptions {
  readonly billing: Pick<BillingSelfServiceOperations, 'openBillingPortal'>;
  readonly principalScope: string;
  readonly request: BillingSelfServicePortalRequest;
  /** Optional explicit idempotency key (defaults to `request.intentId`). */
  readonly idempotencyKey?: string;
  /** Safe return path or return origin validation policy (defaults to rejecting open redirects). */
  readonly returnPolicy?: BillingReturnPathOptions | BillingReturnUrlOptions;
}

function resolveSelfServiceReturnTo(
  requested: string,
  policy: BillingReturnPathOptions | BillingReturnUrlOptions | undefined,
): string {
  if (policy && 'returnOrigin' in policy) {
    return resolveBillingReturnUrl(requested, policy);
  }
  return resolveBillingReturnPath(requested, policy);
}

/**
 * Browser-callable, session-scoped self-service checkout orchestrator.
 *
 * Bridges the browser checkout input contract (`{ intentId, plan, returnTo }`)
 * to the server billing module: validates the return target against open
 * redirects, verifies the requested recurring base price lookup key belongs to
 * the principal's subject, redirects already-paid principals to the billing
 * portal by default, evaluates active catalog promotions, and dispatches
 * idempotent checkout creation.
 */
export async function startBillingSelfServiceCheckout<TPlan extends BillingPlanDefinition>(
  options: BillingSelfServiceCheckoutOptions<TPlan>,
): Promise<BillingSelfServiceRedirectResult> {
  const idempotencyKey = options.idempotencyKey ?? options.request.intentId;
  if (!idempotencyKey.trim()) {
    throw new ApplicationRequestError(422, 'billing_idempotency_key_required');
  }
  const returnTo = resolveSelfServiceReturnTo(options.request.returnTo, options.returnPolicy);
  const price = billingCatalogRecurringPrices(options.catalog).find(
    candidate => candidate.component === 'base' && candidate.lookupKey === options.request.plan,
  );
  const targetPlan = price
    ? options.catalog.plans.find(
        candidate => candidate.id === price.planId && candidate.subject === options.subject && candidate.price !== null,
      )
    : undefined;
  if (!price || !targetPlan) {
    throw new ApplicationRequestError(422, 'billing_plan_unavailable');
  }

  let currentSubscription = options.currentSubscription;
  if (currentSubscription === undefined && options.billing.Subscription) {
    const rows = await options.billing.Subscription.find({
      where: { principalScope: options.principalScope },
      limit: 1,
    });
    currentSubscription = rows[0]?.value ?? null;
  }
  const currentPlan = effectiveBillingPlan(options.catalog, options.subject, currentSubscription ?? undefined);
  if (options.redirectPaidToPortal !== false && currentPlan.price !== null) {
    const portal = await options.billing.openBillingPortal({
      principalScope: options.principalScope,
      returnTo,
      idempotencyKey,
    });
    return {
      url: portal.url,
      provider: portal.provider,
      mode: portal.mode,
      kind: 'portal',
    };
  }

  const seats = options.resolveSeats ? await options.resolveSeats(targetPlan) : 1;
  if (!Number.isSafeInteger(seats) || seats < 1) {
    throw new ApplicationRequestError(422, 'billing_seats_invalid');
  }
  const promotionCodeId = options.promotionCodeId !== undefined ? options.promotionCodeId.trim() : undefined;
  if (options.promotionCodeId !== undefined && (!promotionCodeId || /[/?#\s]|\.\./u.test(promotionCodeId))) {
    throw new Error('Billing checkout promotionCodeId must be a non-empty identifier without /, ?, #, whitespace, or "..".');
  }
  if (promotionCodeId && options.allowPromotionCodes === true) {
    throw new Error('Billing checkout cannot combine promotionCodeId with allowPromotionCodes.');
  }
  const at = options.now ? options.now() : new Date();
  const useRuntimePromo = Boolean(promotionCodeId) || options.allowPromotionCodes === true;
  const catalogPromotion = billingPlanCheckoutPromotion(options.catalog, price.planId, price.interval, at);
  // Suppress only automatic catalog discounts when a runtime promo code or Checkout entry is requested;
  // keep trial offers so plans with a free trial do not lose their trial period.
  const promotion = useRuntimePromo && catalogPromotion?.benefit.kind !== 'trial'
    ? undefined
    : catalogPromotion;
  const items = billingPlanCheckoutItems(options.catalog, price.planId, options.subject, price.interval, seats);
  const checkout = await options.billing.startCheckout({
    principalScope: options.principalScope,
    plan: price.planId,
    items,
    ...(promotion ? { promotion } : {}),
    ...(promotionCodeId ? { promotionCodeId } : {}),
    ...(options.allowPromotionCodes === true ? { allowPromotionCodes: true } : {}),
    returnTo,
    idempotencyKey,
  });
  return {
    url: checkout.url,
    provider: checkout.provider,
    mode: checkout.mode,
    kind: 'checkout',
  };
}

/**
 * Browser-callable, session-scoped billing portal orchestrator.
 *
 * Validates `request.returnTo` against open-redirect vectors (and optional
 * `returnPolicy` allowlist / `returnOrigin`) before opening the provider's
 * customer portal session.
 */
export async function openBillingSelfServicePortal(
  options: BillingSelfServicePortalOptions,
): Promise<BillingSelfServiceRedirectResult> {
  const idempotencyKey = options.idempotencyKey ?? options.request.intentId;
  if (!idempotencyKey.trim()) {
    throw new ApplicationRequestError(422, 'billing_idempotency_key_required');
  }
  const returnTo = resolveSelfServiceReturnTo(options.request.returnTo, options.returnPolicy);
  const portal = await options.billing.openBillingPortal({
    principalScope: options.principalScope,
    returnTo,
    idempotencyKey,
  });
  return {
    url: portal.url,
    provider: portal.provider,
    mode: portal.mode,
    kind: 'portal',
  };
}
