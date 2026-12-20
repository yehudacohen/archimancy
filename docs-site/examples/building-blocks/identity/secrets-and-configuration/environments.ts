// The secrets the support inbox needs in every environment, declared once by name and key.
import { defineEnvironments, generatedSecretRef, secretRef } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './application.js';

export const environments = defineEnvironments(application, {
  databases: ['support'],
  secrets: {
    // An existing secret: the API key of the AI triage model.
    triageModel: secretRef('triage-model', 'apiKey'),
    // A value the platform generates and keeps: the key that signs outgoing webhook payloads.
    webhookSigning: generatedSecretRef('webhook-signing', 'key', { characters: 64 }),
  },
  local: defineLocalRuntime(),
});
