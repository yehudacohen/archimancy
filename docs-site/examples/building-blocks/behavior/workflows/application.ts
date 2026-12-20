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
  body: text('body').notNull(),
  team: text('team'),
  status: text('status').notNull().default('open'),
});
const database = application.database.bind('support', { provider, schema: { tickets }, migrations: { path: './migrations' } });
const Ticket = application.model(tickets, { name: 'Ticket', database });

// A step: retried on its own, and its result is recorded once it succeeds.
const classifyTicket = workflow(
  'tickets.classify.v1',
  {
    input: type({ ticketId: 'string', body: 'string' }),
    output: type({ team: "'billing' | 'technical' | 'general'", wantsCredit: 'boolean' }),
  },
  { retries: 3, executionTimeoutSeconds: 30, idempotencyKey: input => input.ticketId },
  async ({ body }) => {
    const text = body.toLowerCase();
    const team = text.includes('invoice') || text.includes('charge') ? 'billing'
      : text.includes('error') ? 'technical'
      : 'general';
    return { team, wantsCredit: text.includes('refund') };
  },
);

// A decision a person makes while the workflow waits.
const ApproveCredit = workflow.signal('tickets.approve-credit.v1', {
  input: type({ ticketId: 'string' }),
  actions: {
    approve: type({ 'note?': 'string' }),
    reject: type({ reason: 'string' }),
  },
});
application.role('support-lead').can(ApproveCredit.read, ApproveCredit.approve, ApproveCredit.reject);

// Steps that change state run as a service identity that may update tickets. Each is retried on its own.
const TicketWorker = application.serviceIdentity('ticket-worker');
TicketWorker.can(Ticket.update);

const routeTicket = workflow(
  'tickets.route.v1',
  { input: type({ ticketId: 'string', team: 'string' }), output: type({ routed: 'boolean' }) },
  { identity: TicketWorker, authority: [Ticket.update.all()], retries: 3, idempotencyKey: input => input.ticketId },
  async ({ ticketId, team }) => {
    await Ticket.update({ identity: ticketId, patch: { team } });
    return { routed: true };
  },
);

const setTicketStatus = workflow(
  'tickets.set-status.v1',
  { input: type({ ticketId: 'string', status: 'string' }), output: type({ updated: 'boolean' }) },
  { identity: TicketWorker, authority: [Ticket.update.all()], retries: 3 },
  async ({ ticketId, status }) => {
    await Ticket.update({ identity: ticketId, patch: { status } });
    return { updated: true };
  },
);

// The durable workflow. It calls steps, waits for a decision and sleeps; it survives restarts and redeploys.
const resolveTicket = workflow(
  'tickets.resolve.v1',
  {
    input: type({ ticketId: 'string', body: 'string' }),
    output: type({ status: "'routed' | 'credited' | 'credit-declined'" }),
  },
  async (input, context) => {
    const { team, wantsCredit } = await classifyTicket(input, { idempotencyKey: input.ticketId });
    await routeTicket({ ticketId: input.ticketId, team }, { idempotencyKey: `${input.ticketId}:route` });
    if (!wantsCredit) return { status: 'routed' as const };

    const review = await workflow.emitSignal(ApproveCredit, {
      input: { ticketId: input.ticketId },
      target: { ticketId: input.ticketId },
      expiresIn: '24h',
      authorize: [{ role: 'support-lead' }],
    });
    const status = await (await review()).match({
      approve: async () => 'credited' as const,
      reject: async () => 'credit-declined' as const,
      expired: async () => 'credit-declined' as const,
    });
    await setTicketStatus({ ticketId: input.ticketId, status }, { idempotencyKey: `${input.ticketId}:decision` });

    // Wait three days without holding a worker, then close the ticket.
    await context.sleep('72h');
    await setTicketStatus({ ticketId: input.ticketId, status: 'closed' }, { idempotencyKey: `${input.ticketId}:close` });
    return { status };
  },
);

// Start one run per ticket. A repeated start with the same key returns the run that already exists.
export async function startResolveTicket(ticket: { readonly id: string; readonly body: string }) {
  const run = await resolveTicket.start({ ticketId: ticket.id, body: ticket.body }, { idempotencyKey: ticket.id });
  return run.id;
}

// Each new ticket starts a run. The processor may deliver an event twice; the key keeps it to one run.
async function resolveNewTicket(created: { readonly value: { readonly id: string; readonly body: string } }) {
  await startResolveTicket(created.value);
}
Ticket.on.create(resolveNewTicket);
