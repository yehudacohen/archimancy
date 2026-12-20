// Stored agent profiles: support leads edit the triage agent's instructions and tools, then publish a version.
import {
  agents,
  applicationAgentProfileResultSchema,
  assertApplicationAgentExecutionContract,
  loadActiveApplicationAgentProfile,
} from '@archimancy/agents';
import type { ApplicationModelViewContext } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application, database } from './app.js';

export const { AgentProfile } = application.include(agents);

// Profile rows are scoped. This scope is the admitted principal's ID; a shared inbox would scope by its
// workspace instead, so leads and agents read the same profiles.
const scoped = {
  database,
  scope: (context: ApplicationModelViewContext) => context.principal.id,
};

// The published version of one profile, read by the agent at the start of every run.
export const ActiveAgentProfile = AgentProfile.view({
  input: type({ slug: 'string' }),
  output: applicationAgentProfileResultSchema.or('null'),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 1, timeoutMs: 5_000 },
}, function activeAgentProfile(input, context) {
  return loadActiveApplicationAgentProfile(input, context, scoped);
});

// Your publication policy. A behavior change starts a new draft version; only an evaluated version may publish.
const behavior = ['instructions', 'logicalModel', 'tools', 'knowledgeSourceIds', 'memoryWindowMessages',
  'maximumTurns', 'maximumToolCalls', 'outputContract'] as const;
AgentProfile.update.beforeCommit({ history: true }, async function protectAgentProfile(profile, input, context) {
  assertApplicationAgentExecutionContract(profile.value);
  const changesBehavior = behavior.some(field => field in input.patch);
  if (profile.value.state !== 'draft' && changesBehavior) {
    throw new Error('Published and retired versions are immutable. Create a new draft instead.');
  }
  if (input.patch.state === 'published' && profile.value.qualifiedVersion !== profile.value.version) {
    throw new Error('Evaluate this version before publishing it.');
  }
  profile.patch({
    spec: {
      updatedAt: context.now,
      ...(changesBehavior
        ? { version: profile.value.version + 1, qualifiedVersion: null, qualificationScore: null, qualifiedAt: null }
        : {}),
    },
  });
});

application.role('support-lead').can(AgentProfile.create, AgentProfile.update, ActiveAgentProfile);
