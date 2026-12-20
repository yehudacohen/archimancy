import { defineEnvironments } from '@archimancy/runtimes';
import { defineAwsEksRuntime } from '@archimancy/runtimes/aws-eks';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app';
import { identitySchema } from './identity-schema';

/** Where this program runs: the Local runtime for development, AWS EKS for production. */
export const environments = defineEnvironments(application, {
  // Each environment binds these databases in its profile: PostgreSQL in a container locally, a PostgreSQL cluster on EKS.
  databases: ['main'],
  identity: { schema: identitySchema },
  local: defineLocalRuntime(),
  production: defineAwsEksRuntime({ environment: 'production' }),
});
