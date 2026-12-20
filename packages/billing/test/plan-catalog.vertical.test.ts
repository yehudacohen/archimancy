import {
  billingCatalogPromotions, billingPlanCheckoutItems, billingPlanCheckoutPromotion, billingPlanQuota, billingPlanUpgrade,
  defineBillingPlanCatalog, effectiveBillingPlan, parseBillingPlanPromotion,
} from '../src/plan-catalog.js';
import { describe, expect, it } from 'vitest';

const catalog = defineBillingPlanCatalog({
  version: 1, namespace: 'example', defaultPlanId: 'basic',
  plans: [
    { id: 'basic', name: 'Basic', subject: 'person', limits: { records: 2 }, features: { review: false }, price: null },
    { id: 'plus', name: 'Plus', subject: 'person', limits: { records: null }, features: { review: true },
      price: { currency: 'usd', base: { month: 500, year: 5000 } } },
    { id: 'team', name: 'Team', subject: 'organization', limits: { records: null }, features: { review: true },
      price: { currency: 'usd', base: { month: 1000, year: 10000 }, extraSeat: { month: 200, year: 2000 }, includedSeats: 1 } },
  ],
});
const window = { startsAt: '2027-01-01T00:00:00.000Z', endsAt: '2027-03-02T00:00:00.000Z' };
const promotion = {
  name: 'Introductory offer', intervals: ['month'], window,
  eligibility: 'new-subscribers', benefit: { kind: 'percent', percentOff: 50, duration: { kind: 'periods', periods: 3 } },
} as const;

describe('billing plan metadata', () => {
  it('uses retained subscription state and offers the next eligible tier', () => {
    const plan = effectiveBillingPlan(catalog, 'person', { planId: 'plus', status: 'cancelled' });
    expect(plan.id).toBe('basic');
    expect(billingPlanQuota(plan, 'records')).toEqual({ capability: 'records', limit: 2 });
    expect(billingPlanUpgrade(catalog, plan, 'person', 'records', 3)).toEqual({ planId: 'plus', name: 'Plus' });
    expect(effectiveBillingPlan(catalog, 'person', { planId: 'plus', status: 'past_due' }).id).toBe('plus');
    expect(effectiveBillingPlan(catalog, 'person', { planId: 'team', status: 'active' }).id).toBe('basic');
  });

  it('admits an additional tier and a changed limit as data', () => {
    const basic = catalog.plans[0];
    const plus = catalog.plans[1];
    const team = catalog.plans[2];
    const changed = defineBillingPlanCatalog({
      ...catalog,
      plans: [{ ...basic, limits: { records: 1 } },
        { ...plus, id: 'light', name: 'Light', limits: { records: 2 } }, plus, team],
    });
    const plan = effectiveBillingPlan(changed, 'person');
    expect(billingPlanQuota(plan, 'records').limit).toBe(1);
    expect(billingPlanUpgrade(changed, plan, 'person', 'records', 2)?.planId).toBe('light');
    expect(billingPlanUpgrade(changed, plan, 'person', 'records', 3)?.planId).toBe('plus');
  });

  it('rejects malformed product statement labels at catalog admission', () => {
    for (const statementDescriptor of ['12', '12345', 'PREFIX* SUFFIX']) {
      expect(() => defineBillingPlanCatalog({
        ...catalog, plans: [catalog.plans[0], { ...catalog.plans[1], statementDescriptor }, catalog.plans[2]],
      })).toThrow('statement descriptor');
    }
  });

  it('prices a single base plus only the additional seats for each interval', () => {
    expect(billingPlanCheckoutItems(catalog, 'team', 'organization', 'year', 3)).toEqual([
      { price: 'example_team_base_year_usd_10000', quantity: 1 },
      { price: 'example_team_seat_year_usd_2000', quantity: 2 },
    ]);
    expect(billingPlanCheckoutItems(catalog, 'team', 'organization', 'month', 1)).toEqual([
      { price: 'example_team_base_month_usd_1000', quantity: 1 },
    ]);
    expect(() => billingPlanCheckoutItems(catalog, 'team', 'person', 'month', 1)).toThrow('unavailable');
    expect(() => billingPlanCheckoutItems(catalog, 'team', 'organization', 'month', 1.5)).toThrow('unavailable');
  });

  it('selects only scheduled offers for the requested cadence and active checkout window', () => {
    const promoted = defineBillingPlanCatalog({
      ...catalog, plans: [catalog.plans[0], { ...catalog.plans[1], promotion },
        { ...catalog.plans[2], promotion: { ...promotion, window: null, benefit: { kind: 'trial', days: 30 } } }],
    });
    const start = new Date(window.startsAt);
    expect(billingCatalogPromotions(promoted)).toHaveLength(1);
    expect(billingPlanCheckoutPromotion(promoted, 'plus', 'month', new Date(start.valueOf() - 1))).toBeUndefined();
    expect(billingPlanCheckoutPromotion(promoted, 'plus', 'month', start)).toMatchObject({
      catalog: 'example', planId: 'plus', interval: 'month', currency: 'usd', window,
      benefit: promotion.benefit, eligibility: 'new-subscribers',
    });
    expect(billingPlanCheckoutPromotion(promoted, 'plus', 'year', start)).toBeUndefined();
    expect(billingPlanCheckoutPromotion(promoted, 'team', 'month', start)).toBeUndefined();
    expect(billingPlanCheckoutPromotion(promoted, 'plus', 'month', new Date(window.endsAt))).toBeUndefined();
  });

  it('validates exclusive benefits, bounded terms, cadence and the offer window', () => {
    const invalid = [
      { ...promotion, intervals: ['month', 'month'] },
      { ...promotion, eligibility: 'anyone' },
      { ...promotion, window: { ...window, endsAt: window.startsAt } },
      { ...promotion, window: { ...window, endsAt: '2027-02-30T00:00:00.000Z' } },
      { ...promotion, window: { ...window, endsAt: '2027-03-02T00:00:00.500Z' } },
      { ...promotion, benefit: { kind: 'percent', percentOff: 101, duration: { kind: 'once' } } },
      { ...promotion, benefit: { kind: 'fixed', amountOff: 2.5, duration: { kind: 'forever' } } },
      { ...promotion, benefit: { kind: 'fixed', amountOff: 500, duration: { kind: 'periods', periods: 0 } } },
      { ...promotion, benefit: { kind: 'trial', days: 0 } },
      { ...promotion, benefit: { ...promotion.benefit, days: 10 } },
    ];
    for (const value of invalid) expect(() => parseBillingPlanPromotion(value)).toThrow('Invalid billing plan promotion');
    expect(parseBillingPlanPromotion(promotion)).toEqual(promotion);
    expect(() => defineBillingPlanCatalog({
      ...catalog, plans: [{ ...catalog.plans[0], promotion }, catalog.plans[1], catalog.plans[2]],
    })).toThrow('requires a recurring price');
  });
});
