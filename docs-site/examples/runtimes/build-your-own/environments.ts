// The support inbox on Local for development and on your own cluster for production.
import { defineEnvironments } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app.js';
import { defineClusterRuntime } from './cluster-runtime.js';
import { identitySchema } from './identity-schema.js';

export const environments = defineEnvironments(application, {
  databases: ['support'],
  identity: { schema: identitySchema },
  local: defineLocalRuntime(),
  production: defineClusterRuntime({ postgres: { instances: 3 }, replicas: 3 }),
});
