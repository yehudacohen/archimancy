// Every place the support inbox runs, declared once. Each key becomes a profile with the same name.
import { defineEnvironments, envSecretRef, generatedSecretRef } from '@archimancy/runtimes';
import { defineAwsEksRuntime } from '@archimancy/runtimes/aws-eks';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app.js';
import { identitySchema } from './identity-schema.js';

export const environments = defineEnvironments(application, {
  // Shared by every environment: the databases, who can sign in, and the secrets the program reads.
  databases: ['support', 'analytics'],
  identity: { schema: identitySchema },
  secrets: {
    modelApiKey: envSecretRef('TRIAGE_MODEL_API_KEY'),
    webhookSigning: generatedSecretRef('webhook-signing', 'key'),
  },

  // The environments. `local`, `staging` and `production` are shorthands; `environments` takes any other name.
  local: defineLocalRuntime({ variants: { hatchet: { engine: 'hatchet-jetstream' } } }),
  staging: defineAwsEksRuntime({ environment: 'staging', bindingsEnv: 'ARCHIMANCY_PLATFORM_BINDINGS' }),
  environments: {
    demo: defineLocalRuntime({ ports: { postgres: 25500 } }),
  },
});
