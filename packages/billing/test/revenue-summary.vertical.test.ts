import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { expect, it } from 'vitest';
import { readBillingRevenueSummary } from '../src/revenue.js';

it('sums active licensed recurring prices per plan and currency, monthly, without customer identifiers', async () => {
  const engine = new PGlite();
  try {
    await engine.exec(`
      CREATE TABLE archimancy_billing_plans (id text PRIMARY KEY, name text NOT NULL, interval text NOT NULL,
        price_microunits bigint NOT NULL, currency text NOT NULL);
      CREATE TABLE archimancy_subscriptions (id text PRIMARY KEY, principal_scope text NOT NULL, plan_id text NOT NULL,
        status text NOT NULL, provider text NOT NULL, provider_customer_id text NOT NULL);
      CREATE TABLE archimancy_billing_catalog_versions (id text PRIMARY KEY, currency text NOT NULL);
      CREATE TABLE archimancy_billing_catalog_prices (id text PRIMARY KEY, catalog_version_id text NOT NULL, interval text,
        unit_amount_microunits bigint, meter_key text);
      CREATE TABLE archimancy_billing_subscription_items (id text PRIMARY KEY, subscription_id text NOT NULL,
        catalog_price_id text, meter_key text, quantity bigint NOT NULL, active boolean NOT NULL);
      INSERT INTO archimancy_billing_plans VALUES
        ('free', 'Free', 'month', 0, 'usd'), ('basic', 'Basic', 'month', 6000000, 'usd'), ('team', 'Team', 'year', 0, 'usd');
      INSERT INTO archimancy_billing_catalog_versions VALUES ('team-v1', 'usd');
      INSERT INTO archimancy_billing_catalog_prices VALUES
        ('team-base', 'team-v1', 'year', 348000000, NULL), ('team-seat', 'team-v1', 'month', 9000000, NULL),
        ('team-calls', 'team-v1', 'month', 1000, 'calls');
      INSERT INTO archimancy_subscriptions VALUES
        ('s1', 'scope-a', 'basic', 'active', 'stripe-test', 'cus_a'), ('s2', 'scope-b', 'basic', 'active', 'stripe-test', 'cus_b'),
        ('s3', 'scope-c', 'basic', 'trialing', 'stripe-test', 'cus_c'), ('s4', 'scope-d', 'basic', 'cancelled', 'stripe-test', 'cus_d'),
        ('s5', 'scope-e', 'free', 'active', 'stripe-test', 'cus_e'), ('s6', 'scope-f', 'team', 'active', 'stripe-test', 'cus_f'),
        ('s7', 'scope-a', 'basic', 'past_due', 'stripe-test', 'cus_a');
      INSERT INTO archimancy_billing_subscription_items VALUES
        ('i1', 's6', 'team-base', NULL, 1, true), ('i2', 's6', 'team-seat', NULL, 3, true),
        ('i3', 's6', 'team-calls', 'calls', 500, true), ('i4', 's6', 'team-seat', NULL, 2, false);
    `);
    const db = drizzle(engine);
    const summary = await readBillingRevenueSummary({ async execute(query) { return (await db.execute(query)).rows; } },
      new Date('2026-01-01T00:00:00.000Z'));
    expect(summary).toEqual({
      at: '2026-01-01T00:00:00.000Z',
      plans: [
        { planId: 'basic', planName: 'Basic', provider: 'stripe-test', currency: 'usd', trialing: 1, active: 2, pastDue: 1, paused: 0, monthlyRecurringMicrounits: 12_000_000 },
        { planId: 'free', planName: 'Free', provider: 'stripe-test', currency: 'usd', trialing: 0, active: 1, pastDue: 0, paused: 0, monthlyRecurringMicrounits: 0 },
        // 348/12 base plus three active seats; the metered price and the inactive item are excluded.
        { planId: 'team', planName: 'Team', provider: 'stripe-test', currency: 'usd', trialing: 0, active: 1, pastDue: 0, paused: 0, monthlyRecurringMicrounits: 56_000_000 },
      ],
      // Two Basic scopes (one counted once despite a second, past-due subscription) and the item-priced Team scope.
      payingAccounts: 3,
    });
    expect(JSON.stringify(summary)).not.toContain('cus_');
  } finally {
    await engine.close();
  }
});
