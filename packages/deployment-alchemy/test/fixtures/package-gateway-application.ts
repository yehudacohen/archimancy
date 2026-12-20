import { app, config, IdentityProvider } from '@archimancy/archimancy';
import { AgenticStarter } from '@archimancy/start-agentic';
import { installPackageGateway } from './package-gateway-registration.js';

const application = app('neutral-package-identity');
// The selected Starter Ory identity reads its supervisor-provided runtime bindings in every gateway that uses it.
const identity = AgenticStarter.identity({ identitySchema: '{"type":"object"}',
  issuer: config.env('NEUTRAL_IDENTITY_ISSUER'), connection: {
    publicUrl: config.env('NEUTRAL_IDENTITY_PUBLIC'), adminUrl: config.env('NEUTRAL_IDENTITY_ADMIN'),
  } }, { application: 'neutral-package-identity', namespace: 'identity-fixture' });
application.provide(IdentityProvider, identity);
application.profile('local', profile => profile.provide(IdentityProvider, identity));
// A package registers a gateway that authenticates with its own callback.
const ReadItem = installPackageGateway(application);
// The application declares an equivalent gateway that authenticates through the identity provider.
application.gateway('application-identity', {
  visibility: 'internal',
  queries: [ReadItem],
  deployment: {
    namespace: 'identity-fixture',
    cursorSecret: { name: 'fixture-cursor', key: 'key' },
  },
});
export const composition = application.composition;
