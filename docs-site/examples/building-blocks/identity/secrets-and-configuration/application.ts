// The AI triage model is reached over HTTP. Its address and settings are configuration; its API key is a secret.
// The program names where each value comes from; none of the values is read while the program is built.
import { config, secret, StructuredGeneration } from '@archimancy/archimancy';
import { application } from './app.js';

export const productionProfile = application.profile('production', (profile) => {
  profile.provide(StructuredGeneration, StructuredGeneration.http({
    endpoint: config.env.url('TRIAGE_MODEL_URL'),
    defaultProfile: config.env('TRIAGE_MODEL_PROFILE'),
    credential: secret.env('TRIAGE_MODEL_API_KEY'),
    authorization: 'bearer',
    timeoutSeconds: 30,
  }));
});

export { application };
export const composition = application.composition;
