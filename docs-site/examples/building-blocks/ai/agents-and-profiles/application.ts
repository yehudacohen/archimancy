import { AI } from '@archimancy/ai';
import { selectApplicationTanStackTools } from '@archimancy/ai-tanstack';
import { type } from '@archimancy/archimancy/dsl';
import { chat, combineStrategies, maxIterations } from '@tanstack/ai';
import { application, Reply, Ticket } from './app.js';
import { ActiveAgentProfile } from './profiles.js';
import './review.js';

const TriageModel = AI.model('triage', { capabilities: [AI.chat, AI.tools, AI.streaming] });

// The agent's own identity. It may read its profile and update tickets, and nothing else.
const TriageAgent = application.serviceIdentity('triage-agent');
TriageAgent.can(ActiveAgentProfile, Ticket.update);

export const Triage = application.agent('ticket-triage', {
  identity: TriageAgent,
  model: TriageModel,
  instructions: 'Route each new ticket to billing, technical or general.',
  tools: [Ticket.update],
  budgets: { maximumInputTokens: 32_000, maximumOutputTokens: 2_000, timeoutMs: 60_000 },
  executionPolicy: { callerDelegation: 'forbidden', uncertainCompletion: 'escalate' },
}, async (request, context) => {
  // The published profile narrows the declared tools and sets this run's limits.
  const profile = await ActiveAgentProfile({ slug: 'ticket-triage' });
  return chat({
    adapter: context.tanstack.adapter,
    systemPrompts: profile ? [profile.instructions, `Output contract: ${profile.outputContract}`] : [],
    messages: request.messages.slice(-(profile?.memoryWindowMessages ?? 100)),
    threadId: request.threadId,
    runId: context.runId,
    tools: profile ? selectApplicationTanStackTools(context.tanstack.tools, profile.tools) : context.tanstack.tools,
    agentLoopStrategy: combineStrategies([
      maxIterations(profile?.maximumTurns ?? 5),
      ({ toolCallCount }) => toolCallCount < (profile?.maximumToolCalls ?? 8),
    ]),
    context: context.tanstack.execution,
  });
});

// The reply-drafting agent may create drafts and nothing else. Sending is a separate, approved step.
const DraftingAgent = application.serviceIdentity('reply-drafter');
DraftingAgent.can(Reply.create);
export const DraftReply = application.agent('draft-reply', {
  identity: DraftingAgent,
  model: TriageModel,
  instructions: 'Draft a reply to the customer and save it as a draft. Never promise refunds.',
  tools: [Reply.create],
}, async (request, context) => chat({
  adapter: context.tanstack.adapter,
  messages: request.messages,
  threadId: request.threadId,
  runId: context.runId,
  tools: context.tanstack.tools,
  context: context.tanstack.execution,
}));

// A callable agent: typed input and output, keyed by ticket, invoked like a function.
export const SuggestTeam = application.agent('suggest-team', {
  identity: TriageAgent,
  model: TriageModel,
  instructions: 'Suggest the team for this ticket. Do not change it.',
  tools: [Ticket.update],
  contract: {
    input: type({ ticketId: 'string', subject: 'string' }),
    output: type({ team: "'billing' | 'technical' | 'general'" }),
    key: 'ticketId',
  },
}, async (request, context) => chat({
  adapter: context.tanstack.adapter,
  messages: request.messages,
  outputSchema: type({ team: "'billing' | 'technical' | 'general'" }),
  context: context.tanstack.execution,
}));

export const composition = application.composition;
