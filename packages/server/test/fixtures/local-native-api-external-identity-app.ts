import { app, config, Database, defineApplicationCapabilityImplementation, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import type { JsonValue } from '@archimancy/core';
import { type } from 'arktype';

// Domain-neutral cohort: one native database and an identity provider that is
// either an existing external service reached through declared non-secret
// settings, or retained infrastructure with no local contributor.
export const application = app('external-identity-native-api');
const image = `registry.example/postgres@sha256:${'d'.repeat(64)}`;
const primary = Database.postgres.local({ context: 'identity-daemon', image,
  physical: { port: 24351, containerName: 'identity-primary', volumeName: 'identity-primary-data' } });
const Primary = TransactionalDatabase.named('primary');
const primaryBinding = application.provide(Primary, primary);
application.model('Record', { spec: type({ id: 'string' }), database: primaryBinding });

const identity = (lifecycle: 'external' | 'retained', optional = false) => defineApplicationCapabilityImplementation(IdentityProvider, {
  provider: { package: '@neutral/identity', export: lifecycle === 'retained' ? 'Identity.provisioned'
    : optional ? 'Identity.externalOptional' : 'Identity.external', version: '1.0.0' },
  // typecast: typed configuration bindings are provider-owned JSON declarations in implementation configuration.
  configuration: { kind: `neutral-${lifecycle}-identity`, runtimeEnvironment: {
    NEUTRAL_IDENTITY_ISSUER: config.env.url('NEUTRAL_LOCAL_IDENTITY_ISSUER'), NEUTRAL_IDENTITY_REALM: 'neutral',
    ...(optional ? { NEUTRAL_IDENTITY_AUDIENCE: config.env.optional('NEUTRAL_LOCAL_IDENTITY_AUDIENCE') } : {}) } } as unknown as JsonValue,
  runtimeAdapter: '@neutral/identity/runtime', readiness: 'neutral.identity.readiness/v1', lifecycle,
  migration: 'neutral.identity.migration/v1', maturity: 'experimental',
  dependencies: [{ slot: 'database', requirement: TransactionalDatabase, requiredGuarantees: ['transactions'],
    operations: ['database.read'], input: primary, visibility: 'explicitly-provided' }],
  value: IdentityProvider.from(async () => undefined),
});
application.profile('external-identity', profile => {
  profile.provide(Primary, primary);
  profile.provide(IdentityProvider, identity('external'));
});
application.profile('external-identity-optional', profile => {
  profile.provide(Primary, primary);
  profile.provide(IdentityProvider, identity('external', true));
});
// Declaring the same settings never admits retained identity infrastructure
// that has no local contributor.
application.profile('provisioned-identity', profile => {
  profile.provide(Primary, primary);
  profile.provide(IdentityProvider, identity('retained'));
});
export const composition = application.composition;
