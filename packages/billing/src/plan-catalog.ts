import { type } from 'arktype';

export type BillingPlanInterval = 'month' | 'year';

export interface BillingPlanPrice {
  readonly currency: string;
  readonly taxCode?: string;
  /** Integer amounts in the currency's smallest unit. */
  readonly base: Readonly<Record<BillingPlanInterval, number>>;
  readonly extraSeat?: Readonly<Record<BillingPlanInterval, number>>;
  readonly includedSeats?: number;
  readonly placeholder?: boolean;
}

export interface BillingPlanDefinition {
  readonly id: string;
  readonly name: string;
  /** Application-owned scope kind, such as an account or a workspace. */
  readonly subject: string;
  readonly limits: Readonly<Record<string, number | null>>;
  readonly features: Readonly<Record<string, boolean>>;
  /** Optional statement label for every billable product in the plan. */
  readonly statementDescriptor?: string;
  readonly promotion?: BillingPlanPromotion;
  readonly price: BillingPlanPrice | null;
}

const discountDuration = type({ kind: "'once' | 'forever'", '+': 'reject' })
  .or({ kind: "'periods'", periods: 'number.integer > 0', '+': 'reject' });
const promotionBenefit = type({ kind: "'percent'", percentOff: '0 < number <= 100', duration: discountDuration, '+': 'reject' })
  .or({ kind: "'fixed'", amountOff: 'number.integer > 0', duration: discountDuration, '+': 'reject' })
  .or({ kind: "'trial'", days: '1 <= number.integer <= 730', '+': 'reject' });
const promotionSchema = type({
  name: '0 < string <= 40',
  intervals: type("'month' | 'year'").array().atLeastLength(1),
  eligibility: "'new-subscribers'",
  window: type({ startsAt: 'string', endsAt: 'string', '+': 'reject' }).or('null'),
  benefit: promotionBenefit,
  '+': 'reject',
});

/** Discounts apply to the base price. A trial covers the entire subscription. */
export type BillingPlanPromotion = Readonly<Omit<typeof promotionSchema.infer, 'intervals'>> & {
  readonly intervals: readonly BillingPlanInterval[];
};

export interface BillingCheckoutPromotion extends Omit<BillingPlanPromotion, 'intervals' | 'window'> {
  readonly catalog: string;
  readonly planId: string;
  readonly interval: BillingPlanInterval;
  readonly currency: string;
  readonly window: NonNullable<BillingPlanPromotion['window']>;
}

export interface BillingPlanCatalog<TPlan extends BillingPlanDefinition = BillingPlanDefinition> {
  readonly version: 1;
  readonly namespace: string;
  readonly defaultPlanId: string;
  /** Ordered from lowest to highest, including the default plan. */
  readonly plans: readonly TPlan[];
}

const identifier = /^[a-z][a-z0-9-]{0,39}$/u;
const intervals = ['month', 'year'] as const;

function validAmount(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

/** Parses promotion metadata loaded from JSON. A null window leaves the offer unscheduled. */
export function parseBillingPlanPromotion(value: unknown): BillingPlanPromotion {
  const parsed = promotionSchema(value);
  if (parsed instanceof type.errors) throw new Error('Invalid billing plan promotion.', { cause: parsed });
  const { benefit, intervals, name, window } = parsed;
  if (!name.trim() || new Set(intervals).size !== intervals.length
    || (benefit.kind === 'fixed' && !validAmount(benefit.amountOff))
    || (benefit.kind !== 'trial' && benefit.duration.kind === 'periods'
      && !Number.isSafeInteger(benefit.duration.periods * (intervals.includes('year') ? 12 : 1)))
    || (window && (!isUtcSecond(window.startsAt) || !isUtcSecond(window.endsAt) || window.startsAt >= window.endsAt))) {
    throw new Error('Invalid billing plan promotion.');
  }
  return parsed;
}

function isUtcSecond(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/u.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

/** The window applies to new checkouts. Its start is inclusive and its end is exclusive. */
export function billingPromotionWindowOpen(
  window: BillingPlanPromotion['window'], at: Date,
): window is NonNullable<BillingPlanPromotion['window']> {
  return !!window && Date.parse(window.startsAt) <= at.valueOf() && at.valueOf() < Date.parse(window.endsAt);
}

/** Admits plan metadata and preserves the application's additional typed metadata. */
export function defineBillingPlanCatalog<const TCatalog extends Omit<BillingPlanCatalog, 'version'> & { readonly version: number }>(
  catalog: TCatalog,
): TCatalog & { readonly version: 1 } {
  const { version } = catalog;
  if (version !== 1 || !identifier.test(catalog.namespace)) throw new Error('Invalid billing catalog version or namespace.');
  const ids = new Set<string>();
  for (const plan of catalog.plans) {
    if (!identifier.test(plan.id) || ids.has(plan.id) || !plan.name.trim() || !identifier.test(plan.subject))
      throw new Error('Invalid or duplicate billing plan identity.');
    ids.add(plan.id);
    if (Object.values(plan.limits).some(limit => limit !== null && (!Number.isSafeInteger(limit) || limit < 0))
      || Object.values(plan.features).some(enabled => typeof enabled !== 'boolean'))
      throw new Error('Invalid billing plan limits or features.');
    const descriptor = plan.statementDescriptor;
    if (descriptor !== undefined && (typeof descriptor !== 'string'
      || !/^[ -~]{5,22}$/u.test(descriptor) || !/[a-z]/iu.test(descriptor)
      || /[<>\\"'*]/u.test(descriptor) || descriptor.trim() !== descriptor)) {
      throw new Error('Invalid subscription statement descriptor.');
    }
    if (plan.price) {
      const { currency, base, extraSeat, includedSeats } = plan.price;
      if (!/^[a-z]{3}$/u.test(currency) || intervals.some(interval => !validAmount(base[interval]))
        || (extraSeat && intervals.some(interval => !validAmount(extraSeat[interval])))
        || (extraSeat ? !Number.isSafeInteger(includedSeats) || (includedSeats ?? -1) < 0 : includedSeats !== undefined))
        throw new Error('Invalid recurring or seat price.');
    }
    if (plan.promotion !== undefined) {
      if (!plan.price) throw new Error('A billing plan promotion requires a recurring price.');
      parseBillingPlanPromotion(plan.promotion);
    }
  }
  if (catalog.plans.find(plan => plan.id === catalog.defaultPlanId)?.price !== null)
    throw new Error('The billing catalog must define a free default plan.');
  return { ...catalog, version };
}

/** Scheduled terms, including future windows that a provider can prepare in advance. */
export function billingCatalogPromotions(catalog: BillingPlanCatalog): readonly BillingCheckoutPromotion[] {
  return catalog.plans.flatMap(({ id, price, promotion }) => {
    if (!price || !promotion?.window) return [];
    const { intervals, window, ...terms } = promotion;
    return intervals.map(interval => ({ ...terms, window, interval, catalog: catalog.namespace, planId: id, currency: price.currency }));
  });
}

export function billingPlanCheckoutPromotion(
  catalog: BillingPlanCatalog, planId: string, interval: BillingPlanInterval, at: Date,
): BillingCheckoutPromotion | undefined {
  return billingCatalogPromotions(catalog).find(promotion =>
    promotion.planId === planId && promotion.interval === interval && billingPromotionWindowOpen(promotion.window, at));
}

/** Resolve an entitlement from the billing module's canonical subscription row. */
export function effectiveBillingPlan<TPlan extends BillingPlanDefinition>(
  catalog: BillingPlanCatalog<TPlan>,
  subject: string,
  subscription?: { readonly planId: string; readonly status: string },
): TPlan {
  const current = subscription && ['active', 'trialing', 'past_due'].includes(subscription.status)
    ? catalog.plans.find(plan => plan.id === subscription.planId && plan.subject === subject)
    : undefined;
  const fallback = catalog.plans.find(plan => plan.id === catalog.defaultPlanId);
  if (!fallback) throw new Error('The billing catalog has no default plan.');
  return current ?? fallback;
}

/** Project the effective plan's limit into Usage's entitlement quota contract. */
export function billingPlanQuota(plan: BillingPlanDefinition, capability: string) {
  const limit = plan.limits[capability];
  if (limit === undefined) throw new Error('The billing plan does not define this entitlement quota.');
  return { capability, limit };
}

/** Find an upgrade for a quota refusal without including plans for a different subject. */
export function billingPlanUpgrade(
  catalog: BillingPlanCatalog,
  plan: BillingPlanDefinition,
  subject: string,
  capability: string,
  requested: number,
) {
  const rank = catalog.plans.findIndex(candidate => candidate.id === plan.id);
  const next = catalog.plans.slice(rank + 1).find(candidate => {
    const allowance = candidate.limits[capability];
    return candidate.subject === subject && (allowance === null || (allowance !== undefined && requested <= allowance));
  });
  return next ? { planId: next.id, name: next.name } : null;
}

export interface BillingCatalogRecurringPrice {
  readonly planId: string;
  readonly productKey: string;
  readonly productName: string;
  readonly component: 'base' | 'seat';
  readonly lookupKey: string;
  readonly interval: BillingPlanInterval;
  readonly currency: string;
  readonly unitAmount: number;
  readonly taxCode?: string;
  readonly statementDescriptor?: string;
}

export function billingCatalogRecurringPrices(catalog: BillingPlanCatalog): readonly BillingCatalogRecurringPrice[] {
  return catalog.plans.flatMap(plan => {
    const price = plan.price;
    if (!price) return [];
    const parts = [{ component: 'base' as const, amounts: price.base },
      ...(price.extraSeat ? [{ component: 'seat' as const, amounts: price.extraSeat }] : [])];
    return parts.flatMap(({ component, amounts }) => intervals.map(interval => {
      const productKey = `${catalog.namespace}_${plan.id}_${component}`;
      return {
        planId: plan.id, productKey, productName: component === 'base' ? plan.name : `${plan.name} additional seat`,
        component, lookupKey: `${productKey}_${interval}_${price.currency}_${amounts[interval]}`,
        interval, currency: price.currency, unitAmount: amounts[interval],
        ...(price.taxCode ? { taxCode: price.taxCode } : {}),
        ...(plan.statementDescriptor ? { statementDescriptor: plan.statementDescriptor.toUpperCase() } : {}),
      };
    }));
  });
}

/** Select the recurring logical lookup keys and price the active membership count. */
export function billingPlanCheckoutItems(
  catalog: BillingPlanCatalog,
  planId: string,
  subject: string,
  interval: BillingPlanInterval,
  seats: number,
): readonly { readonly price: string; readonly quantity: number }[] {
  const plan = catalog.plans.find(candidate => candidate.id === planId && candidate.subject === subject);
  const price = plan?.price;
  if (!price || !intervals.includes(interval) || !Number.isSafeInteger(seats) || seats < 1)
    throw new Error('The billing plan or checkout quantity is unavailable.');
  const additionalSeats = Math.max(0, seats - (price.includedSeats ?? 0));
  return billingCatalogRecurringPrices(catalog).filter(part => part.planId === planId && part.interval === interval)
    .map(part => ({
      price: part.lookupKey,
      quantity: part.component === 'base' ? 1 : additionalSeats,
    })).filter(item => item.quantity > 0);
}

export interface BillingCatalogSyncAction {
  readonly operation: 'create-product' | 'update-product' | 'create-price' | 'create-coupon' | 'create-promotion-code';
  readonly planId: string;
  readonly key: string;
  readonly amount?: number;
  readonly currency?: string;
  readonly statementDescriptor?: string;
  readonly percentOff?: number;
  readonly interval?: BillingPlanInterval;
  readonly duration?: 'once' | 'periods' | 'forever';
  readonly periods?: number;
  readonly startsAt?: string;
  readonly endsAt?: string;
}

export interface BillingCatalogSyncInput {
  readonly catalog: BillingPlanCatalog;
  readonly mode: 'plan' | 'apply';
}
