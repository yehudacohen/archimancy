// One Local environment and one AWS EKS environment for the support inbox. Each key becomes a profile:
// `archimancy dev --profile local`, `archimancy deploy --profile staging`.
import { defineEnvironments, envSecretRef } from '@archimancy/runtimes';
import { defineAwsEksRuntime } from '@archimancy/runtimes/aws-eks';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app.js';

const identitySchema = JSON.stringify({
  $id: 'https://schemas.example.com/person.json',
  type: 'object',
  properties: { traits: { type: 'object', properties: { email: { type: 'string', format: 'email' } } } },
});

export const environments = defineEnvironments(application, {
  databases: ['support'],
  identity: { schema: identitySchema },
  secrets: { triageModel: envSecretRef('TRIAGE_MODEL_API_KEY') },
  local: defineLocalRuntime({
    postgres: { maxConnections: 200 },
  }),
  staging: defineAwsEksRuntime({
    environment: 'staging',
    // The platform publishes this product's bindings; the deploy job puts them in this variable.
    bindingsEnv: 'SUPPORT_INBOX_BINDINGS',
    internetEgress: true,
  }),
});
