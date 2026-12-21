import { app, applicationGraphFor, postgres, trustedContext } from '@archimancy/archimancy';
import { applicationRelationalModelOptionsFor, field, model } from '@archimancy/archimancy/drizzle';
import { validateApplicationGraph } from '@archimancy/core';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import { billing, LocalPayments, PaymentProvider } from '../src/index.js';
import {
  applicationBillingCustomers,
  applicationBillingMigrationCheckpoints,
  applicationBillingObservationAuthorizations,
  applicationBillingUsageLedger,
  applicationPaymentEvents,
  applicationSubscriptions,
} from '../src/schema.js';

describe('billing model access authority', () => {
  it('requires trusted principal scope for every scope-bearing application model', () => {
    for (const model of [
      applicationBillingCustomers,
      applicationBillingObservationAuthorizations,
      applicationSubscriptions,
      applicationBillingUsageLedger,
      applicationPaymentEvents,
    ]) {
      expect(applicationRelationalModelOptionsFor(model).access).toBe('required');
    }
    expect(applicationRelationalModelOptionsFor(applicationBillingMigrationCheckpoints).access).toBe('global');
    expect(applicationRelationalModelOptionsFor(applicationSubscriptions).revision).toBe('revision');
  });

  it('compiles the promoted Billing lifecycle with a replicated provider-bound worker', () => {
    const application = app('billing-exact-lifecycle-consumer', { spec: type({ profile: "'starter' | 'dedicated'" }), status: type({ ready: 'boolean' }) });
    const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
    const BillingIntent = model('billing_intents', {
      id: field.text('id').primaryKey(), principalScope: field.text('principal_scope').notNull(),
      subscriptionId: field.text('subscription_id').notNull(), provider: field.text('provider').notNull(),
      providerSubscriptionId: field.text('provider_subscription_id').notNull(), generation: field.text('generation').notNull(),
      operation: field.text('operation').notNull(), plan: field.text('plan').notNull(),
      expectedRevision: field.text('expected_revision').notNull(),
    }, { name: 'BillingIntent', access: 'required', revision: false });
    application.database.postgres('application', { schema: { BillingIntent }, access: postgres.rls({ context: PrincipalScope, column: 'principalScope', default: 'global' }) });
    application.profile(application.installation.spec, 'profile')
      .provide(PaymentProvider.named('primary'))
      .starter(() => LocalPayments.simulated())
      .dedicated(() => LocalPayments.simulated())
      .exhaustive();
    const Billing = application.include(billing);
    BillingIntent.on.create({ processor: { replicas: 1, concurrency: 2 } }, async function dispatchExactBillingIntent(created) {
      const captured = created.value;
      const exactTarget = { subscriptionId: captured.subscriptionId, principalScope: captured.principalScope, provider: captured.provider, providerSubscriptionId: captured.providerSubscriptionId, generation: captured.generation };
      if (captured.operation === 'change') {
        await Billing.changeSubscriptionExact({ intentId: captured.id, expectedRevision: captured.expectedRevision, target: exactTarget, plan: captured.plan, timing: 'immediate' });
      } else {
        await Billing.cancelSubscriptionExact({ intentId: captured.id, expectedRevision: captured.expectedRevision, target: exactTarget, timing: 'immediate' });
      }
    });
    expect(Billing.changeSubscriptionExact).toBeTypeOf('function');
    expect(Billing.cancelSubscriptionExact).toBeTypeOf('function');
    expect(Billing.resolveSubscriptionEffectUnknown).toBeTypeOf('function');
    const graph = applicationGraphFor(application.composition);
    expect(graph && validateApplicationGraph(graph)).toEqual([]);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'streamProcessor', deployment: expect.objectContaining({ replicas: 1, concurrency: 8 }) }),
      expect.objectContaining({ kind: 'model', name: 'BillingMigrationCheckpoint' }),
      expect.objectContaining({ kind: 'model', name: 'BillingObservationAuthorization' }),
    ]));
    const intentConsumer = graph?.nodes.find(node => node.kind === 'streamProcessor' && node.name.includes('billing-intent'));
    expect(intentConsumer).toMatchObject({ kind: 'streamProcessor', deployment: expect.objectContaining({ concurrency: 2 }) });
    expect(intentConsumer && 'handlerSource' in intentConsumer ? intentConsumer.handlerSource : '').toContain('changeSubscriptionExact');
    const paymentProjection = graph?.nodes.find(node =>
      node.kind === 'streamProcessor'
      && node.name === 'project-payment-subscription-create'
    );
    expect(paymentProjection).toMatchObject({
      functionNativeTransaction: {
        primaryModel: { nodeId: 'model.subscription' },
        modelBindings: expect.arrayContaining([
          { identifier: 'Subscription.edit', access: 'write', writeMode: 'mutate', model: { nodeId: 'model.subscription' } },
          { identifier: 'SubscriptionEffect.insert', access: 'write', writeMode: 'create', model: { nodeId: 'model.subscription-effect' } },
          { identifier: 'subscriptions.edit', access: 'write', writeMode: 'mutate', model: { nodeId: 'model.subscription' } },
          { identifier: 'subscriptionEffects.insert', access: 'write', writeMode: 'create', model: { nodeId: 'model.subscription-effect' } },
        ]),
      },
    });
    expect(paymentProjection && 'handlerSource' in paymentProjection ? paymentProjection.handlerSource : '').toContain('customers.create');
    expect(paymentProjection && 'handlerSource' in paymentProjection ? paymentProjection.handlerSource : '').toContain('subscriptions.create');
  });
});
