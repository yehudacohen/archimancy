// Neutral two-service source-update fixture; no provider effects or real credentials.
import { app, Database, IdentityProvider, TransactionalDatabase, defineApplicationProviderRuntime, defineApplicationCapabilityImplementation, type ApplicationIdentityProvider } from '@archimancy/archimancy';
import { type } from 'arktype';
export const application = app('source-update-neutral');
const primary = Database.postgres.local({ context: 'inert-update-daemon', image: `docker.io/library/postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25493, containerName: 'neutral-update-postgres', volumeName: 'neutral-update-data' } });
const binding = application.provide(TransactionalDatabase, primary);
application.model('Authority', { spec: type({ id: 'string' }), database: binding });
const accepts = IdentityProvider.accepts;
if (!accepts) throw new Error('Missing identity validation');
const runtimeIdentity = defineApplicationProviderRuntime(IdentityProvider, {
  implementation: 'neutral-update-identity', configuration: {}, providers: {}, validate: accepts,
  construct: async (): Promise<ApplicationIdentityProvider> => ({ kind: 'identity-provider', authenticationMode: 'provider-evidence',
    authenticate: async () => { throw new Error('Neutral identity requires a fixture credential'); },
    authenticateOptional: async () => ({ state: 'absent' }), ready: async () => {},
    handle: async () => new Response('not_found', { status: 404 }) }),
});
const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
  provider: { package: '@neutral/update-fixture', export: 'identity', version: '1.0.0' },
  configuration: { kind: 'neutral-update-identity' }, runtimeAdapter: '@archimancy/identity/server',
  readiness: 'neutral.update.identity.ready/v1', lifecycle: 'external', migration: 'neutral.update.identity/v1',
  maturity: 'beta', value: runtimeIdentity,
});
application.profile('local', profile => { profile.provide(TransactionalDatabase, primary); profile.provide(IdentityProvider, identity); });
export const AlphaPing = application.http('alpha').post('ping', '/alpha', { input: type({}), output: type({ message: 'string' }) },
  async () => ({ message: 'alpha-initial' })).public();
export const BetaPing = application.http('beta').post('ping', '/beta', { input: type({}), output: type({ message: 'string' }) },
  async () => ({ message: 'beta-unchanged' })).public();
export const composition = application.composition;
