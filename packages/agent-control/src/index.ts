import { agents } from '@archimancy/agents';
import { approvals } from '@archimancy/approvals';
import { conversations } from '@archimancy/conversations';
import { evaluations } from '@archimancy/evals';
import { usage } from '@archimancy/usage';

export * from './governance.js';
export * from './guards.js';
export * from './managed-agent.js';
export * from './workbench.js';

/**
 * Convenience reference to the runtime-neutral Archimancy modules that back
 * `@archimancy/agent-control` (zero Rivet or email dependencies).
 */
export const agentControlModules = Object.freeze({
  agents,
  conversations,
  approvals,
  usage,
  evaluations,
});
