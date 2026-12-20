import { app, defineApplicationProviderRuntime, defineApplicationCapabilityImplementation, IdentityProvider, type ApplicationIdentityProvider, type ApplicationIdentityAuthenticationResult } from '@archimancy/archimancy';
export function createPlan() {
  const validate = IdentityProvider.accepts;
  if (!validate) throw new Error('Missing public neutral identity guard');
  const value = defineApplicationProviderRuntime(IdentityProvider, {
    implementation: 'neutral-imported-guard', validate,
    construct: async (): Promise<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>> => ({ kind: 'identity-provider', authenticate: async () => undefined }),
  });
  const implementation = defineApplicationCapabilityImplementation(IdentityProvider, {
    provider: { package: '@neutral/runtime', export: 'identity', version: '1' },
    configuration: { kind: 'neutral-imported-guard' }, runtimeAdapter: '@neutral/runtime',
    readiness: 'neutral.identity.ready.v1', migration: 'neutral.identity.migration.v1', lifecycle: 'external',
    maturity: 'beta', value,
  });
  const application = app('neutral-minified-provider-guard');
  application.profile('local', profile => profile.provide(IdentityProvider, implementation));
  return application.implementationPlan('local');
}
