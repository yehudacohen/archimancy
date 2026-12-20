import { IdentityProvider } from '@archimancy/archimancy';
import { defineEnvironments } from '@archimancy/runtimes';
import { defineAwsEksRuntime } from '@archimancy/runtimes/aws-eks';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app';
import { identitySchema } from './identity-schema';

// Who you are on Local: a fixed person with the roles you choose. Change subject and roles, then restart,
// to act as someone else. Never select this provider outside your machine.
const developer = IdentityProvider.deterministic({
  mode: 'starter',
  application: 'my-app',
  subject: 'ana',
  audience: ['my-app'],
  catalogRevision: 'local-dev',
  authorityRevision: 'local-dev',
  roles: ['support-agent'],
});

/** Where this program runs: the Local runtime for development, AWS EKS for production. */
export const environments = defineEnvironments(application, {
  databases: ['main'],
  // `custom`: Local selects no developer identity of its own; the profile provides one.
  identity: { schema: identitySchema, provider: 'custom' },
  local: defineLocalRuntime({
    providers: (profile) => {
      profile.provide(IdentityProvider, developer);
    },
  }),
  production: defineAwsEksRuntime({ environment: 'production' }),
});
