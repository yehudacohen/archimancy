import { app, ContainerRegistry, Database, defineApplicationCapabilityImplementation, defineApplicationProvider,
  defineApplicationProviderRuntime, TransactionalDatabase, WorkflowGateway } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

// Domain-neutral cohort: one native database whose schema is migrated, and a
// runtime secret read by a provider's private runtime selected in the profile.
const application = app('runtime-secret-native-api');
const image = `registry.example/postgres@sha256:${'c'.repeat(64)}`;
const primary = Database.postgres.local({ context: 'runtime-secret-daemon', image,
  physical: { port: 24351, containerName: 'runtime-secret-primary', volumeName: 'runtime-secret-primary-data' } });
const Primary = TransactionalDatabase.named('primary');
const records = pgTable('records', { id: text('id').primaryKey() });
const database = application.database.bind('records', { provider: application.provide(Primary, primary), schema: { records } });

interface Verifier { readonly kind: 'neutral-verifier'; verify(payload: string): Promise<boolean> }
const isVerifier = (value: unknown): value is Verifier => Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'neutral-verifier');
const Verifiers = defineApplicationProvider<Verifier>({ interface: 'NeutralSignatureVerifier', version: 'v1', accepts: isVerifier }).named('primary');
const verifierRuntime = defineApplicationProviderRuntime(Verifiers, {
  implementation: 'neutral-verifier',
  validate: isVerifier,
  postgres: { primary: Primary },
  construct: async () => ({ kind: 'neutral-verifier' as const, async verify() { return true; } }),
});
application.runtimeSecret('neutral-signing-key', { value: type({ key: 'string' }), readers: [verifierRuntime], database });

application.profile('local', profile => {
  profile.provide(Primary, primary);
  profile.provide(ContainerRegistry, ContainerRegistry.local());
  profile.provide(WorkflowGateway.named('private'), WorkflowGateway.local());
  profile.provide(Verifiers, defineApplicationCapabilityImplementation(Verifiers, {
    provider: { package: '@neutral/verifier', export: 'Verifier.local', version: '1.0.0' },
    configuration: { kind: 'neutral-verifier' }, runtimeAdapter: '@neutral/verifier/private-runtime',
    readiness: 'neutral.verifier.readiness/v1', lifecycle: 'external', migration: 'neutral.verifier.migration/v1',
    maturity: 'experimental', value: verifierRuntime,
  }));
});
export const composition = application.composition;
