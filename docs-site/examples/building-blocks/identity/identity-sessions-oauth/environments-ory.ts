// Local with real sign-in: `archimancy dev` runs Ory Kratos and Hydra next to the application.
import { IdentityProvider } from '@archimancy/archimancy';
import { defineEnvironments } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app.js';
import { identitySchema } from './identity-schema.js';
import { oryIdentity } from './ory-identity.js';

export const environments = defineEnvironments(application, {
  databases: ['support'],
  // `custom`: Local selects no developer identity; the profile provides Ory instead.
  identity: { schema: identitySchema, provider: 'custom' },
  local: defineLocalRuntime({
    providers: (profile) => {
      profile.provide(IdentityProvider, oryIdentity);
    },
  }),
});
