// Where the support inbox runs. `local` becomes the profile that `archimancy dev --profile local` starts.
import { defineEnvironments } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app.js';
import { identitySchema } from './identity-schema.js';

export const environments = defineEnvironments(application, {
  databases: ['support'],
  identity: { schema: identitySchema },
  local: defineLocalRuntime(),
});
