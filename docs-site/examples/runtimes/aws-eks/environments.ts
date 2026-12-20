// The support inbox on Local for development and on a shared AWS EKS platform for staging and production.
import { defineEnvironments, generatedSecretRef } from '@archimancy/runtimes';
import { defineAwsEksRuntime } from '@archimancy/runtimes/aws-eks';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app.js';
import { identitySchema } from './identity-schema.js';

export const environments = defineEnvironments(application, {
  databases: ['support'],
  identity: { schema: identitySchema },
  // A secret the platform generates once and keeps across applies. Only its name travels in the spec.
  secrets: { webhookSigning: generatedSecretRef('webhook-signing', 'key') },
  local: defineLocalRuntime(),
  staging: defineAwsEksRuntime({
    environment: 'staging',
    // `archimancy deploy` puts the platform's published bindings in this variable while it compiles the profile.
    bindingsEnv: 'ARCHIMANCY_PLATFORM_BINDINGS',
    uses: { actorRuntime: 'rivet', eventLog: 'rivet', workflowEngine: 'rivet' },
  }),
  production: defineAwsEksRuntime({
    environment: 'prod',
    bindingsEnv: 'ARCHIMANCY_PLATFORM_BINDINGS',
    uses: { actorRuntime: 'rivet', eventLog: 'rivet', workflowEngine: 'rivet' },
    quota: { cpu: '4', memory: '8Gi', pods: 20 },
  }),
});
