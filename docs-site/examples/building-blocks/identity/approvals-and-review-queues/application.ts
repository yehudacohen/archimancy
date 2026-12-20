// Two kinds of approval in the support inbox: a support lead decides a credit while a workflow waits, and a
// person approves each change an AI agent makes to their customer record.
import { type ApplicationQueryPrincipal, app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
const workflow = application.workflow;

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  status: text('status').notNull().default('open'),
  decidedBy: text('decided_by'),
  decisionId: text('decision_id'),
});
const customers = pgTable('customers', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  plan: text('plan').notNull(),
});
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const database = application.database.bind('support', { provider, schema: { tickets, customers }, migrations: './migrations' });
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Customer = application.model(customers, { name: 'Customer', database });

// 1. The decision: who may see it and act on it is the support-lead role's grants.
export const ApproveCredit = workflow.signal('tickets.approve-credit.v1', {
  input: type({ ticketId: 'string', amount: 'number > 0', reason: 'string' }),
  actions: {
    approve: type({ 'note?': 'string' }),
    reject: type({ reason: 'string' }),
  },
});
application.role('support-lead').can(ApproveCredit.read, ApproveCredit.approve, ApproveCredit.reject);

// 2. The review queue: pending credit requests, delivered live to the reviewer screen.
function isSupportLead(principal: ApplicationQueryPrincipal): boolean {
  return principal.roles?.includes('support-lead') === true;
}
export const PendingCredits = ApproveCredit.subscribe('pending-credits', {
  delivery: 'sse',
  authorize: ({ principal }) => isSupportLead(principal),
});

// 3. A step records who decided and the ID of that decision.
const TicketWorker = application.serviceIdentity('ticket-worker');
TicketWorker.can(Ticket.update);
const recordDecision = workflow(
  'tickets.record-credit-decision.v1',
  {
    input: type({ ticketId: 'string', status: 'string', 'decidedBy?': 'string', 'decisionId?': 'string' }),
    output: type({ recorded: 'boolean' }),
  },
  { identity: TicketWorker, authority: [Ticket.update.all()], retries: 3, idempotencyKey: input => input.ticketId },
  async ({ ticketId, status, decidedBy, decisionId }) => {
    await Ticket.update({ identity: ticketId, patch: { status, decidedBy, decisionId } });
    return { recorded: true };
  },
);

// 4. The workflow asks, waits up to a day without holding a worker, and acts on the outcome.
export const requestCredit = workflow(
  'tickets.request-credit.v1',
  {
    input: type({ ticketId: 'string', amount: 'number > 0', reason: 'string' }),
    output: type({ status: "'credited' | 'credit-declined'" }),
  },
  async (input) => {
    const review = await workflow.emitSignal(ApproveCredit, {
      input,
      target: { ticketId: input.ticketId },
      expiresIn: '24h',
      authorize: [{ role: 'support-lead' }],
    });
    type Outcome = { status: 'credited' | 'credit-declined'; decidedBy?: string; decisionId?: string };
    const outcome = await (await review()).match<Outcome>({
      approve: async ({ actor, receipt }) => ({ status: 'credited', decidedBy: actor.id, decisionId: receipt.id }),
      reject: async ({ actor, receipt }) => ({ status: 'credit-declined', decidedBy: actor.id, decisionId: receipt.id }),
      expired: async () => ({ status: 'credit-declined' }),
    });
    await recordDecision({ ticketId: input.ticketId, ...outcome }, { idempotencyKey: `${input.ticketId}:credit` });
    return { status: outcome.status };
  },
);

// 5. A route decides the request as the person who calls it. The decider is the admitted principal, never input.
const api = application.http('api');
export const approveCreditRequest = api.post('approve-credit', '/credit-requests/:id/approve', {
  input: type({ 'note?': 'string' }),
  output: type({ status: 'string' }),
  authorize: () => true, // The support-lead grants on ApproveCredit decide who may approve.
}, async (request) => {
  const { note } = request.input;
  const result = await ApproveCredit.decide(request.params.id ?? '', 'approve', note === undefined ? {} : { note });
  return { status: result.status };
});

// 6. Per-call approval: when an agent changes a customer for a person, that person approves the exact call.
Customer.update.requireApproval({
  expiresIn: '15m',
  message: 'Change this customer record?',
  preview: ['identity', 'patch'],
});
application.role('agent').can(Customer.update.all());

export const composition = application.composition;
