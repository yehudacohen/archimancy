import {
  app,
  type ApplicationProviderPrivateRuntime,
  Database,
  defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime,
  EventLog,
  postgres,
  secret,
  TransactionalDatabase,
  trustedContext,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import {
  applicationBillingPaymentEventSchema,
  applicationBillingPaymentWebhookResultSchema,
  billingWithProvider,
  PaymentProvider,
} from '@archimancy/billing';
import { StripePayments } from '@archimancy/billing-stripe';

const namespace = 'sandbox-payment-fixture-system';
const application = app('sandbox-payment-fixture', { namespace });
const provider = PaymentProvider.named('sandbox');
const databaseProvider = TransactionalDatabase.named('primary');
const scope = trustedContext('principalScope', { schema: type('string') });
const reference = { apiVersion: 'v1', kind: 'Secret', name: 'fixture-payments', namespace } as const;
const validate = PaymentProvider.accepts;
if (!validate) throw new Error('The PaymentProvider guard is required.');

type SandboxRuntime = ApplicationProviderPrivateRuntime<
  { environment: unknown; apiKey: unknown; publishableKey: unknown; webhookSecret: unknown },
  Record<never, never>
>;
function constructSandbox({ credentials }: SandboxRuntime) {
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
  construct: constructSandbox,
});
application.profile('local', profile => {
  const database = Database.postgres.local();
  profile.provide(TransactionalDatabase, database);
  profile.provide(databaseProvider, database);
  profile.provide(EventLog, EventLog.jetStream({ name: 'sandbox-payment-events', namespace }));
  profile.provide(provider, defineApplicationCapabilityImplementation(provider, {
    provider: { package: '@archimancy/billing-stripe', export: 'StripePayments', version: '0.1.0' },
    configuration: { kind: 'fixture-payment-adapter', mode: 'test' }, runtimeAdapter: '@archimancy/billing-stripe',
    readiness: 'fixture.payments.ready.v1', lifecycle: 'application', migration: 'fixture.payments.migration.v1',
    maturity: 'experimental', value: selected,
  }));
});
application.database.bind('application', {
  provider: application.inject(databaseProvider),
  schema: {},
  access: postgres.rls({ context: scope, column: 'principalScope', default: 'global' }),
});
const Billing = application.include(billingWithProvider(provider));
export const ReceivePaymentEvent = application.http('payments').webhook('receive', '/webhooks/payments', {
  event: applicationBillingPaymentEventSchema,
  output: applicationBillingPaymentWebhookResultSchema,
  trustPrincipalScope: true,
  authenticate: Billing.verifyWebhook,
}, async ({ input }) => Billing.recordPaymentEvent(input));

export const sandboxPaymentApplication = application.composition;
