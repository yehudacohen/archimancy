import { AI, AIBackend } from '@archimancy/ai';
import { app, config, Database, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { chat } from '@tanstack/ai';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
// The production profile binds PostgreSQL and routes the logical model `triage` through an AI gateway to a real backend.
application.profile('production', profile => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres());
  profile.provide(AI, AI.envoy({
    versions: { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' },
    models: {
      triage: {
        fallback: 'disabled',
        backends: [
          AIBackend.anthropic('anthropic', {
            model: config.env('TRIAGE_MODEL'),
            credentials: { apiVersion: 'v1', kind: 'Secret', name: 'anthropic', key: 'api-key' },
            capabilities: ['chat', 'tools'],
          }),
        ],
      },
    },
    requestPolicy: { timeoutMs: 60_000, retries: 1 },
  }));
});
// Local profile: credential-free deterministic AI provider with no network call; production uses the Envoy AI Gateway above.
const development = AI.deterministic({
  fixture: {
    response: 'Routed to billing.',
    tool: { index: 1, input: { identity: 't-1', patch: { team: 'billing' } } },
  },
});
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
  profile.provide(AI, development);
});
const provider = application.inject(TransactionalDatabase.named('support'));
// Workflow tasks with `requires: [AI]` resolve AI on the default composition as well as inside profiles.
application.provide(AI, development);
// Agents are served through a gateway that admits callers. This fixed support agent is for development only.
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter',
  application: 'support-inbox',
  subject: 'agent-1',
  catalogRevision: 'dev',
  authorityRevision: 'dev',
  roles: ['support-agent'],
}));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  team: text('team'),
  status: text('status').notNull().default('open'),
});
const messages = pgTable('messages', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  body: text('body').notNull(),
});
const database = application.database.bind('support', {
  provider,
  schema: { tickets, messages },
  migrations: { path: './migrations' },
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Message = application.model(messages, { name: 'Message', database });

// 1. The logical model: the capabilities triage needs, never a vendor or a model ID.
export const TriageModel = AI.model('triage', {
  capabilities: [AI.chat, AI.tools],
  constraints: { latencyClass: 'standard', minimumContextTokens: 16_000 },
});

// 2. Tools are operations you already have: a read of one ticket's messages and the ticket update.
export const TicketThread = Message.view({
  input: type({ ticketId: 'string' }),
  output: Message.schema.select.array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 50 },
}, function ticketThread(input, context) {
  return context.select(Message)
    .where((message) => message.ticketId.eq(input.ticketId))
    .orderBy((message) => message.id.asc());
});

// 4. The agent runs as its own service identity, which may read threads and update tickets, nothing else.
const TriageAgent = application.serviceIdentity('triage-agent');
TriageAgent.can(TicketThread, Ticket.update);

export const Triage = application.agent('ticket-triage', {
  identity: TriageAgent,
  model: TriageModel,
  instructions: 'Read the ticket thread, then set the ticket team to billing, technical or general.',
  tools: [TicketThread, Ticket.update],
  budgets: { maximumInputTokens: 32_000, maximumOutputTokens: 2_000, timeoutMs: 60_000 },
}, async (request, context) => chat({
  adapter: context.tanstack.adapter,
  messages: request.messages,
  threadId: request.threadId,
  runId: context.runId,
  tools: context.tanstack.tools,
  context: context.tanstack.execution,
}));

// 5. A model call inside a workflow step: retried with the step, and recorded under the step's attempt.
const Summarizer = application.serviceIdentity('ticket-summarizer');
Summarizer.can(Ticket.update);
export const summarizeTicket = application.workflow(
  'tickets.summarize.v1',
  { input: type({ ticketId: 'string', thread: 'string' }), output: type({ summary: 'string' }) },
  { requires: [AI], identity: Summarizer, authority: [Ticket.update.all()], retries: 2, idempotencyKey: input => input.ticketId },
  async (input, context) => {
    const ai = context.use(AI);
    const summary = await chat({
      adapter: ai.adapter(TriageModel),
      messages: [{ role: 'user', content: `Summarize this support thread in one sentence:\n\n${input.thread}` }],
      stream: false,
      middleware: [ai.context.archimancy.persistenceMiddleware],
      context: ai.context,
    });
    await Ticket.update({ identity: input.ticketId, patch: { subject: summary.slice(0, 200) } });
    return { summary };
  },
);

export const composition = application.composition;
