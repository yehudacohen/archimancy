import { app, postgres, trustedContext } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { type } from '@archimancy/archimancy/dsl';
import { billing, LocalPayments, PaymentProvider } from '@archimancy/billing';

const application = app('billing-exact-compiled', { spec: type({ profile: "'starter' | 'dedicated'" }), status: type({ ready: 'boolean' }) });
const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
const intents = model('billing_exact_intents', {
  id: field.text('id').primaryKey(),
  principalScope: field.text('principal_scope').notNull(),
  subscriptionId: field.text('subscription_id').notNull(),
  provider: field.text('provider').notNull(),
  providerSubscriptionId: field.text('provider_subscription_id').notNull(),
  generation: field.text('generation').notNull(),
  operation: field.text('operation').notNull(),
  plan: field.text('plan').notNull(),
  expectedRevision: field.text('expected_revision').notNull(),
}, { name: 'BillingExactIntent', access: 'required', revision: false });
application.database.postgres('application', {
  schema: { intents },
  access: postgres.rls({ context: PrincipalScope, column: 'principalScope', default: 'global' }),
});
application.profile(application.installation.spec, 'profile')
  .provide(PaymentProvider.named('primary'))
  .starter(() => LocalPayments.simulated())
  .dedicated(() => LocalPayments.simulated())
  .exhaustive();
const Billing = application.include(billing);
intents.on.create({ processor: { replicas: 1, concurrency: 2 } }, async function dispatchExactBillingIntent(created) {
  const value = created.value;
  const target = { subscriptionId: value.subscriptionId, principalScope: value.principalScope, provider: value.provider, providerSubscriptionId: value.providerSubscriptionId, generation: value.generation };
  if (value.operation === 'change') {
    await Billing.changeSubscriptionExact({ intentId: value.id, expectedRevision: value.expectedRevision, target, plan: value.plan, timing: 'immediate' });
  } else {
    await Billing.cancelSubscriptionExact({ intentId: value.id, expectedRevision: value.expectedRevision, target, timing: 'immediate' });
  }
});

export const billingExactApplication = application.composition;
