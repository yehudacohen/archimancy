import { applicationGraphFor } from '@archimancy/archimancy';
import { LocalPayments } from '@archimancy/billing';
import { expect, it } from 'vitest';
import { application } from './application.js';

it('simulates checkout and the portal with no payment account', async () => {
  const payments = LocalPayments.simulated({
    origin: 'http://localhost:3000',
    clock: () => new Date('2026-12-01T00:00:00.000Z'),
  });
  const checkout = await payments.startCheckout({
    principalScope: 'workspace:acme',
    plan: 'team',
    returnTo: '/settings/billing',
    idempotencyKey: 'checkout-1',
  });
  expect(checkout).toMatchObject({ provider: 'local', mode: 'simulated' });
  expect(checkout.url.startsWith('http://localhost:3000/billing/simulated/checkout/')).toBe(true);

  // The same idempotency key opens the same portal session.
  const portal = { principalScope: 'workspace:acme', returnTo: '/settings/billing', idempotencyKey: 'portal-1' };
  const first = await payments.openPortal({ ...portal, providerCustomerId: checkout.providerCustomerId ?? '' });
  const second = await payments.openPortal({ ...portal, providerCustomerId: checkout.providerCustomerId ?? '' });
  expect(second).toEqual(first);
});

it('selects one payment provider, serves the billing routes and grants entitlements from subscriptions', () => {
  const ids = applicationGraphFor(application.composition)?.nodes.map((node) => node.id) ?? [];
  expect(ids).toEqual(expect.arrayContaining([
    'provider.payment-provider.v1alpha1.primary',
    'server.billing',
    'streamProcessor.project-payment-subscription-create',
    'streamProcessor.grant-new-plan-create',
    'streamProcessor.grant-changed-plan-update',
  ]));
});
