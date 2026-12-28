import {
  app,
  type ApplicationProviderPrivateRuntime,
  Database,
  defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime,
  EventLog,
  IdentityProvider,
  postgres,
  secret,
  TransactionalDatabase,
  trustedContext,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import {
  type ApplicationPaymentProvider,
  billingWithProvider,
  defineBillingPlanCatalog,
  PaymentProvider,
} from '@archimancy/billing';
import { StripePayments } from '@archimancy/billing-stripe';

export const namespace = 'maintained-billing-fixture-system';
export const application = app('maintained-billing-fixture', { namespace });
const provider = PaymentProvider.named('primary');
const databaseProvider = TransactionalDatabase.named('primary');
const scope = trustedContext('principalScope', { schema: type('string') });
const reference = { apiVersion: 'v1', kind: 'Secret', name: 'fixture-billing-payments', namespace } as const;
const validate = PaymentProvider.accepts;
if (!validate) throw new Error('The PaymentProvider guard is required.');

export const catalog = defineBillingPlanCatalog({
  version: 1,
  namespace: 'neutral',
  defaultPlanId: 'free',
  plans: [
    {
      id: 'free',
      name: 'Free',
      subject: 'account',
      limits: { records: 5 },
      features: { exports: false },
      price: null,
    },
    {
      id: 'pro',
      name: 'Pro',
      subject: 'account',
      limits: { records: 500 },
      features: { exports: true },
      price: { currency: 'usd', base: { month: 1500, year: 15000 } },
    },
  ],
});

type SandboxRuntime = ApplicationProviderPrivateRuntime<
  { environment: unknown; apiKey: unknown; publishableKey: unknown; webhookSecret: unknown },
  Record<never, never>
>;
function constructBillingProvider({ credentials }: SandboxRuntime): ApplicationPaymentProvider {
  return StripePayments.fromSandbox(credentials);
}

const selected = defineApplicationProviderRuntime(provider, {
  implementation: 'fixture-payment-adapter',
  validate,
  credentials: {
    environment: { secret: reference, key: 'mode', source: secret.env('FIXTURE_PAYMENT_MODE') },
    apiKey: { secret: reference, key: 'apiKey', source: secret.env('FIXTURE_PAYMENT_API_KEY') },
    publishableKey: { secret: reference, key: 'publishableKey', source: secret.env('FIXTURE_PAYMENT_PUBLISHABLE_KEY') },
    webhookSecret: { secret: reference, key: 'webhookSecret', source: secret.env('FIXTURE_PAYMENT_WEBHOOK_SECRET') },
  },
  construct: constructBillingProvider,
});

application.profile('local', profile => {
  const database = Database.postgres.local();
  profile.provide(TransactionalDatabase, database);
  profile.provide(databaseProvider, database);
  profile.provide(EventLog, EventLog.jetStream({ name: 'maintained-billing-events', namespace }));
  profile.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter',
    application: 'maintained-billing-fixture',
    subject: 'reader',
    audience: ['maintained-billing-fixture'],
    catalogRevision: 'catalog-v1',
    authorityRevision: 'authority-v1',
  }));
  profile.provide(provider, defineApplicationCapabilityImplementation(provider, {
    provider: { package: '@archimancy/billing-stripe', export: 'StripePayments', version: '0.1.0' },
    configuration: { kind: 'fixture-payment-adapter', mode: 'test' },
    runtimeAdapter: '@archimancy/billing-stripe',
    readiness: 'fixture.payments.ready.v1',
    lifecycle: 'application',
    migration: 'fixture.payments.migration.v1',
    maturity: 'experimental',
    value: selected,
  }));
});

application.database.bind('application', {
  provider: application.inject(databaseProvider),
  schema: {},
  access: postgres.rls({ context: scope, column: 'principalScope', default: 'global' }),
});

export const Billing = application.include(billingWithProvider(provider));
