import { app, ApplicationHost, config, Database, defineApplicationCapabilityImplementation, defineApplicationProviderRuntime,
  IdentityProvider, TransactionalDatabase, type ApplicationIdentityProvider, type ApplicationIdentityAuthenticationResult } from '@archimancy/archimancy';
import { AgenticStarter } from '@archimancy/start-agentic';
import { type } from 'arktype';

export const application = app('nested-identity-native-api');
const context = { application: 'nested-identity-native-api', namespace: 'neutral-identity-system' };
const Primary = TransactionalDatabase.named('primary');
const primary = Database.postgres.local({ context: 'identity-daemon', image: `registry.example/postgres@sha256:${'d'.repeat(64)}`,
  physical: { port: 24371, containerName: 'nested-identity-primary', volumeName: 'nested-identity-primary-data' } });
const binding = application.provide(Primary, primary);
application.model('Record', { spec: type({ id: 'string' }), database: binding });
const browser = AgenticStarter.identity({ identitySchema: '{"type":"object"}', issuer: config.env('NEUTRAL_BROWSER_ISSUER'),
  connection: { publicUrl: config.env('NEUTRAL_BROWSER_PUBLIC'), adminUrl: config.env('NEUTRAL_BROWSER_ADMIN') } },
context, IdentityProvider.named('neutral-browser'));
const accepts = IdentityProvider.accepts;
if (!accepts) throw new Error('Missing identity validation contract');
const privateIdentity = defineApplicationProviderRuntime(IdentityProvider, {
  implementation: 'neutral-evidence-browser-composition', configuration: { issuer: config.env.url('NEUTRAL_EVIDENCE_ISSUER') },
  providers: { browser: { input: browser, operations: ['authenticate', 'authenticateOptional', 'handle', 'ready'] } },
  validate: accepts,
  construct: async (runtime): Promise<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>> => ({
    kind: 'identity-provider', authenticationMode: 'provider-evidence',
    authenticate: request => runtime.providers.browser.authenticate(request),
    authenticateOptional: request => runtime.providers.browser.authenticateOptional(request),
    handle: request => runtime.providers.browser.handle(request),
    ready: () => runtime.providers.browser.ready(),
  }),
});
const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
  provider: { package: '@neutral/application', export: 'composedIdentity', version: '1.0.0' },
  configuration: { kind: 'neutral-evidence-browser-composition' }, runtimeAdapter: '@archimancy/identity/server',
  readiness: 'neutral.identity.ready.v1', lifecycle: 'external', migration: 'neutral.identity.migration.v1', maturity: 'beta', value: privateIdentity,
});
const host = ApplicationHost.managed({ name: 'neutral-nested-identity-host', port: 24372 });
application.provide(ApplicationHost, host);
application.profile('local', profile => { profile.provide(Primary, primary); profile.provide(IdentityProvider, identity); profile.provide(ApplicationHost, host); });
export const Ping = application.http('api').post('ping', '/ping', { input: type({}), output: type({ ok: 'boolean' }) },
  async () => ({ ok: true }));
export const composition = application.composition;
