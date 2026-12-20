// Recovering failed work in the support inbox: a stream handler that dead-letters instead of pausing, and a
// workflow an operator may run once more after it failed.
import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const workflow = application.workflow;

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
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

// 1. After five failed attempts, a reply goes to the dead-letter store and the handler moves on.
//    Without deadLetter: true, the handler pauses on that reply until you fix it.
export const ReopenOnReply = Message.on.create({
  retry: { maxAttempts: 5, initialDelayMs: 500, maxDelayMs: 30_000, deadLetter: true },
}, async function reopenTicket(created) {
  await Ticket.update({ identity: created.value.ticketId, patch: { status: 'open' } });
});

// 2. A workflow whose effects are safe to repeat opts in to one operator-requested retry of the whole run.
const TicketWorker = application.serviceIdentity('ticket-worker');
TicketWorker.can(Ticket.update);
export const escalateTicket = workflow(
  'tickets.escalate.v1',
  { input: type({ ticketId: 'string' }), output: type({ escalated: 'boolean' }) },
  {
    identity: TicketWorker,
    authority: [Ticket.update.all()],
    retries: 3,
    idempotencyKey: (input: { readonly ticketId: string }) => input.ticketId,
    terminalRecovery: { mode: 'explicit', replaySafeEffects: true, maxTotalAttempts: 2 },
  },
  async ({ ticketId }) => {
    await Ticket.update({ identity: ticketId, patch: { status: 'escalated' } });
    return { escalated: true };
  },
);

const http = application.http('api', { namespace: 'support-inbox' });

// The route a support agent calls. Its idempotency-key header identifies the original request.
export const escalate = http.post('escalate-ticket', '/tickets/escalate', {
  input: type({ ticketId: 'string' }),
  output: type({ escalated: 'boolean' }),
  authorize: (_request, { principal }) => principal.id.length > 0,
}, async ({ input }) => escalateTicket.run(input));

// 3. The operator's route: look up the original run, and retry it once only if it is confirmed failed.
export const recoverEscalation = http.post('recover-escalation', '/operations/escalations/recover', {
  input: type({ ticketId: 'string', requestKey: 'string', recoveryId: 'string' }),
  output: type({ escalated: 'boolean' }),
  authorize: (_request, { principal }) => principal.roles?.includes('application-operator') === true,
  workflowOrigins: { escalation: escalate },
}, async ({ input }, context) => {
  const origin = { alias: 'escalation', requestIdempotencyKey: input.requestKey, workflowIdempotencyKey: input.ticketId };
  const original = await context.lookupWorkflowStart(escalateTicket, { ticketId: input.ticketId }, origin);
  if (original.state !== 'admitted' || !('status' in original)) {
    throw new Error('The original escalation cannot be observed yet; try again later.');
  }
  if (original.status.phase !== 'Failed' && original.status.phase !== 'TimedOut') {
    throw new Error(`The original escalation is ${original.status.phase}; nothing to recover.`);
  }
  return context.recoverOriginalWorkflow(escalateTicket, { ticketId: input.ticketId }, origin, {
    expectedAttempt: 1,
    recoveryRequestId: input.recoveryId,
  });
});

export const composition = application.composition;
