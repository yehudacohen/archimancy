// Declaring identity once makes every runtime supply an IdentityProvider. On Local it is a fixed developer.
import { defineEnvironments } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app.js';
import { identitySchema } from './identity-schema.js';

export const environments = defineEnvironments(application, {
  databases: ['support'],
  identity: { schema: identitySchema },
  local: defineLocalRuntime(),
});
