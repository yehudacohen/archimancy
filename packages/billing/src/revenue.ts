import { type } from 'arktype';
import { type SQL, sql } from 'drizzle-orm';

interface RevenueReader {
  execute(query: SQL): PromiseLike<readonly Record<string, unknown>[]>;
}
const count = 'number.integer >= 0';
const planRows = type({
  plan_id: 'string', plan_name: 'string', provider: 'string', currency: 'string',
  trialing: count, active: count, past_due: count, paused: count, monthly: 'number >= 0',
}).array();
const payingRows = type({ paying: count }).array();

export type BillingSubscriptionCounts = {
  readonly trialing: number;
  readonly active: number;
  readonly pastDue: number;
  readonly paused: number;
};

/** One plan's subscriptions and normalized monthly recurring amount in one currency. */
export interface BillingPlanRevenue extends BillingSubscriptionCounts {
  readonly planId: string;
  readonly planName: string;
  /** The payment provider binding that owns the subscriptions, so a console can label test-mode revenue. */
  readonly provider: string;
  readonly currency: string;
  /** Licensed recurring prices only (metered usage excluded), normalized to a 30.4-day month. */
  readonly monthlyRecurringMicrounits: number;
}

export interface BillingRevenueSummary {
  readonly at: string;
  readonly plans: readonly BillingPlanRevenue[];
  /** Distinct billing scopes with an active subscription to a priced plan. */
  readonly payingAccounts: number;
}

// Calendar-average month: a year is twelve months; a week is 52/12 of a month.
const monthly = (amount: SQL, interval: SQL) => sql`(case ${interval}
  when 'month' then ${amount}::numeric
  when 'year' then ${amount}::numeric / 12
  when 'week' then ${amount}::numeric * 52 / 12
  when 'day' then ${amount}::numeric * 365 / 12
  else 0 end)`;

/**
 * Operator revenue summary over the retained subscription state. It reads only
 * plan, status, price and quantity columns (never customer or provider
 * identifiers), so a dashboard or operator tool can show plans and recurring
 * revenue without access to billing contacts.
 */
export async function readBillingRevenueSummary(db: RevenueReader, now = new Date()): Promise<BillingRevenueSummary> {
  const priced = sql`
    with subscriptions as (
      select s.id, s.principal_scope, s.plan_id, s.status, s.provider
      from archimancy_subscriptions s
      where s.status in ('trialing', 'active', 'past_due', 'paused')
    ), licensed as (
      select i.subscription_id, v.currency,
        sum(${monthly(sql`p.unit_amount_microunits * i.quantity`, sql`p.interval`)}) as amount
      from archimancy_billing_subscription_items i
      join archimancy_billing_catalog_prices p on p.id = i.catalog_price_id
      join archimancy_billing_catalog_versions v on v.id = p.catalog_version_id
      where i.active and i.meter_key is null and p.meter_key is null
      group by i.subscription_id, v.currency
    ), priced as (
      select s.*, coalesce(l.currency, b.currency) as currency, b.name as plan_name,
        coalesce(l.amount, ${monthly(sql`b.price_microunits`, sql`b.interval`)}) as amount
      from subscriptions s
      join archimancy_billing_plans b on b.id = s.plan_id
      left join licensed l on l.subscription_id = s.id
    )
  `;
  const rows = planRows.assert(await db.execute(sql`
    ${priced}
    select plan_id, plan_name, provider, currency,
      count(*) filter (where status = 'trialing')::int as trialing,
      count(*) filter (where status = 'active')::int as active,
      count(*) filter (where status = 'past_due')::int as past_due,
      count(*) filter (where status = 'paused')::int as paused,
      round(coalesce(sum(amount) filter (where status = 'active'), 0))::float8 as monthly
    from priced
    group by plan_id, plan_name, provider, currency
    order by plan_id, provider, currency`));
  const paying = payingRows.assert(await db.execute(sql`
    ${priced}
    select count(distinct principal_scope)::int as paying from priced where status = 'active' and amount > 0`));
  return {
    at: now.toISOString(),
    plans: rows.map(row => ({
      planId: row.plan_id, planName: row.plan_name, provider: row.provider, currency: row.currency,
      trialing: row.trialing, active: row.active, pastDue: row.past_due, paused: row.paused,
      monthlyRecurringMicrounits: row.monthly,
    })),
    payingAccounts: paying[0]?.paying ?? 0,
  };
}
