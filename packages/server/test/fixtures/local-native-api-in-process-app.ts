import { AnalyticalDatabase, Analytics, app, ContainerRegistry, Database, defineApplicationCapabilityImplementation,
  defineApplicationProvider, TransactionalDatabase, WorkflowGateway } from '@archimancy/archimancy';
import { type } from 'arktype';

// Domain-neutral cohort: one native database, one external runtime-only
// registry and one infrastructure-free provider constructed in-process.
export const application = app('in-process-native-api');
const image = `registry.example/postgres@sha256:${'b'.repeat(64)}`;
const primary = Database.postgres.local({ context: 'in-process-daemon', image,
  physical: { port: 24341, containerName: 'in-process-primary', volumeName: 'in-process-primary-data' } });
const Primary = TransactionalDatabase.named('primary');
const primaryBinding = application.provide(Primary, primary);
application.model('Record', { spec: type({ id: 'string' }), database: primaryBinding });

application.profile('local', profile => {
  profile.provide(Primary, primary);
  profile.provide(ContainerRegistry, ContainerRegistry.local());
  profile.provide(WorkflowGateway.named('private'), WorkflowGateway.local());
});
// A provider constructed in-process over the selected native database is
// admitted; its workload consumes the existing selected connection slot.
application.profile('dependent', profile => {
  profile.provide(Primary, primary);
  profile.provide(ContainerRegistry, ContainerRegistry.local());
  profile.provide(WorkflowGateway.named('private'), WorkflowGateway.local());
  profile.provide(AnalyticalDatabase.named('primary'), Analytics.postgres({ database: primaryBinding, schema: 'neutral_analytics' }));
});
// The same in-process provider over a database outside the admitted native
// set has no selected local connection authority; it stays refused by identity.
const Reporting = TransactionalDatabase.named('reporting');
const reporting = Database.externalPostgres({ name: 'neutral-reporting', connection: { secretName: 'neutral-reporting-app' } });
application.profile('foreign-database', profile => {
  profile.provide(Primary, primary);
  profile.provide(Reporting, reporting);
  profile.provide(AnalyticalDatabase.named('primary'), Analytics.postgres({ database: reporting, schema: 'neutral_analytics' }));
});
// An otherwise infrastructure-free member whose callable runtime binding
// declares environment and a Secret reference: the in-process class would
// start it without that projection, so it stays refused by identity.
interface NeutralCallable { readonly kind: 'neutral-callable'; readonly invoke: () => Promise<string> }
const Callable = defineApplicationProvider<NeutralCallable>({
  interface: 'NeutralCallable', version: 'v1', guarantees: ['callable'],
  runtime: {
    operations: { invoke: { module: '@example/neutral-callable/runtime', export: 'invoke', access: 'none' } },
    bind: () => ({ env: { NEUTRAL_CALLABLE_MODE: 'deterministic' },
      secretEnv: { NEUTRAL_CALLABLE_TOKEN: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-callable' }, key: 'token' } } }),
  },
  accepts: (value): value is NeutralCallable => Boolean(value && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'neutral-callable' && typeof Reflect.get(value, 'invoke') === 'function'),
});
const callable = defineApplicationCapabilityImplementation(Callable, {
  provider: { package: '@example/neutral-callable', export: 'deterministic', version: '1.0.0' },
  configuration: { kind: 'neutral-callable' }, runtimeAdapter: '@example/neutral-callable/runtime',
  readiness: 'neutral-callable.ready.v1', lifecycle: 'application', migration: 'neutral-callable.migration.v1',
  evidence: ['neutral-callable.conformance'], maturity: 'beta',
  value: { kind: 'neutral-callable', invoke: async () => 'called' },
});
application.profile('callable-runtime', profile => {
  profile.provide(Primary, primary);
  profile.provide(Callable, callable);
});
// The same member whose callable runtime declares only literal non-secret
// environment: admitted, and its consuming workload projects that environment.
const EnvironmentCallable = defineApplicationProvider<NeutralCallable>({
  interface: 'NeutralEnvironmentCallable', version: 'v1', guarantees: ['callable'],
  runtime: {
    operations: { invoke: { module: '@example/neutral-environment-callable/runtime', export: 'invoke', access: 'none' } },
    bind: () => ({ env: { NEUTRAL_CALLABLE_MODE: 'deterministic', NEUTRAL_CALLABLE_FIXTURES: '[]' } }),
  },
  accepts: (value): value is NeutralCallable => Boolean(value && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'neutral-callable' && typeof Reflect.get(value, 'invoke') === 'function'),
});
application.profile('callable-environment', profile => {
  profile.provide(Primary, primary);
  profile.provide(EnvironmentCallable, defineApplicationCapabilityImplementation(EnvironmentCallable, {
    provider: { package: '@example/neutral-environment-callable', export: 'deterministic', version: '1.0.0' },
    configuration: { kind: 'neutral-callable' }, runtimeAdapter: '@example/neutral-environment-callable/runtime',
    readiness: 'neutral-callable.ready.v1', lifecycle: 'application', migration: 'neutral-callable.migration.v1',
    evidence: ['neutral-callable.conformance'], maturity: 'beta',
    value: { kind: 'neutral-callable', invoke: async () => 'called' },
  }));
});
// A member the application never injects but that would own infrastructure:
// removing it from a later apply could orphan that infrastructure, so it is
// refused by identity instead of being pruned.
application.profile('unreached-infrastructure', profile => {
  profile.provide(Primary, primary);
  profile.provide(EnvironmentCallable, defineApplicationCapabilityImplementation(EnvironmentCallable, {
    provider: { package: '@example/neutral-infrastructure-callable', export: 'deterministic', version: '1.0.0' },
    configuration: { kind: 'neutral-callable' }, runtimeAdapter: '@example/neutral-infrastructure-callable/runtime',
    deploymentContributor: '@example/neutral-infrastructure-callable/contributor',
    readiness: 'neutral-callable.ready.v1', lifecycle: 'application', migration: 'neutral-callable.migration.v1',
    evidence: ['neutral-callable.conformance'], maturity: 'beta',
    value: { kind: 'neutral-callable', invoke: async () => 'called' },
  }));
});
export const composition = application.composition;
