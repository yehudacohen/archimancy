import { module } from '@archimancy/archimancy';
import { applicationAgentProfiles, applicationAgentSchema } from './schema.js';

export * from './schema.js';
export * from './queries.js';

export const agents = module(
  'agents',
  { schema: applicationAgentSchema },
  () => ({ AgentProfile: applicationAgentProfiles }),
);
