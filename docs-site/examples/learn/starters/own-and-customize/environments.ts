import { defineEnvironments } from '@archimancy/runtimes';
import { defineAwsEksRuntime } from '@archimancy/runtimes/aws-eks';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from '../../start-here/quickstart/app';
import { identitySchema } from '../../start-here/quickstart/identity-schema';

/** The API starter's environments, with the Local runtime's PostgreSQL settings changed through its options. */
export const environments = defineEnvironments(application, {
  databases: ['main'],
  identity: { schema: identitySchema },
  local: defineLocalRuntime({
    postgres: { context: 'desktop-linux', maxConnections: 200 },
  }),
  production: defineAwsEksRuntime({ environment: 'production' }),
});
