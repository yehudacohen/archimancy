import { createDefaultPiiRedactor, defineManagedAgent, type ManagedAgentTurnExecutor } from '@archimancy/agent-control';
import { AI } from '@archimancy/ai';
import { app, Database, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
  // A fixed signed-in support lead for development. Production profiles bind a real identity provider.
  profile.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter',
    application: 'support-inbox',
    subject: 'lead-1',
    catalogRevision: 'dev',
    authorityRevision: 'dev',
    roles: ['support-lead'],
  }));
});
const provider = application.inject(TransactionalDatabase.named('support'));

const credits = pgTable('credits', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  amount: text('amount').notNull(),
});
const database = application.database.bind('support', { provider, schema: { credits }, migrations: { path: './migrations' } });
export const Credit = application.model(credits, { name: 'Credit', database, access: 'global' });

// 1. The model turn. Development returns a fixed proposal; production calls your model here.
const proposeCredit: ManagedAgentTurnExecutor = async request => {
  if (request.messages.some(message => message.role === 'tool')) return { text: 'The credit is issued.', tokensUsed: 120 };
  return {
    text: 'The customer was charged twice. I propose a credit of 20.',
    tokensUsed: 420,
    toolCall: { tool: 'issueCredit', arguments: { ticketId: request.conversationId, amount: '20' } },
  };
};

// 2. The managed agent: a credit tool that always waits for approval, budgets, and PII redaction.
export const CreditDesk = defineManagedAgent(application, 'credit-desk', {
  mode: 'turn-loop',
  model: AI.model('credit-desk', { capabilities: [AI.chat, AI.tools] }),
  tools: [{
    name: 'issueCredit',
    description: 'Credit a customer for a ticket.',
    approval: 'require-approval',
    execute: async (input, context) => Credit.create({
      id: `${context.conversationId}:credit`,
      ticketId: String(input.ticketId),
      amount: String(input.amount),
    }),
  }],
  budget: { maxTokensPerRun: 20_000, maxCostUsdPerRun: 0.5, maxTurns: 4, maxToolCalls: 2 },
  qualification: { requireQualifiedProfile: true, minimumScore: 1 },
  piiRedactor: createDefaultPiiRedactor(),
  turnExecutor: proposeCredit,
});
const desk = CreditDesk.createController();

// 3. A turn for one ticket. The customer's own AI opt-out stops the turn before any model call.
export async function askCreditDesk(ticketId: string, prompt: string, customer: { id: string; aiOptOut: boolean }) {
  return desk.runTurn({
    conversationId: ticketId,
    principalScope: 'support-inbox',
    prompt,
    subjects: [{ id: customer.id, aiOptOut: customer.aiOptOut }],
    qualification: { profileVersion: 3, qualifiedVersion: 3, qualificationScore: 1 },
  });
}

// 4. A support lead decides. The controller records the signed-in lead admitted for this route as the decider.
const http = application.http('credit-desk', { namespace: 'support-inbox' });
export const decideCredit = http.post('decide-credit', '/credit-desk/reviews/:reviewId', {
  input: type({ approved: 'boolean', 'reason?': 'string' }),
  output: type({ status: "'completed' | 'awaiting_approval' | 'rejected'" }),
  authorize: (_request, context) => context.principal.roles?.includes('support-lead') === true,
}, async (request) => {
  const result = await desk.deliverApprovalSignal({
    reviewId: request.params.reviewId ?? '',
    approved: request.input.approved,
    ...(request.input.reason ? { reason: request.input.reason } : {}),
  });
  return { status: result.status };
});

export const composition = application.composition;
