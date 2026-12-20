import { ApplicationRequestError, TransactionalDatabase, type } from '@archimancy/archimancy';
import { application } from './app';
import { environments } from './environments';
import { messages, tickets } from './schema';

// The program asks for a transactional database named `main`; each environment's profile supplies the real one.
const provider = application.inject(TransactionalDatabase.named('main'));
const database = application.database.bind('main', { provider, schema: { tickets, messages }, migrations: '../drizzle' });
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Message = application.model(messages, { name: 'Message', database });

// A live view: every ticket that is not closed, newest first.
export const Inbox = Ticket.view({
  input: type({}),
  output: Ticket.schema.select.array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 100 },
}, function inbox(_input, context) {
  return context.select(Ticket)
    .where((ticket) => ticket.status.notEq('closed'))
    .orderBy((ticket) => [ticket.createdAt.desc(), ticket.id.asc()]);
});

// A second live view: one ticket's thread, oldest message first.
export const Thread = Message.view({
  input: type({ ticketId: 'string' }),
  output: Message.schema.select.array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 200 },
}, function thread(input, context) {
  return context.select(Message)
    .where((message) => message.ticketId.eq(input.ticketId))
    .orderBy((message) => [message.createdAt.asc(), message.id.asc()]);
});

const http = application.http('api', { namespace: 'my-app-system' });
export const listTickets = http.get('list-tickets', '/tickets', Inbox);
export const readThread = http.get('read-thread', '/thread', Thread);

// A customer opens a ticket with a first message. Ids come from the idempotency key, so a retry writes the same rows.
export const openTicket = http.post('open-ticket', '/tickets', {
  input: type({ customerEmail: 'string.email', subject: 'string > 0', body: 'string > 0' }),
  output: type({ id: 'string' }),
  authorize: (_request, context) => context.principal.id.length > 0,
}, async (request, context) => {
  const ticket = await Ticket.create({
    id: `t-${context.idempotencyKey}`,
    customerEmail: request.input.customerEmail,
    subject: request.input.subject,
  });
  await Message.create({ id: `${ticket.identity}:opened`, ticketId: ticket.identity, author: 'customer', body: request.input.body });
  return { id: ticket.identity };
});

// A command: a support agent replies to a ticket. It writes one Message; the event it commits does the rest.
export const replyToTicket = http.post('reply-to-ticket', '/tickets/:ticketId/replies', {
  input: type({ body: 'string > 0' }),
  output: type({ messageId: 'string' }),
  authorize: (_request, context) => context.principal.id.length > 0,
}, async (request, context) => {
  const ticketId = request.params.ticketId ?? '';
  const ticket = await Ticket.get(ticketId);
  if (!ticket) throw new ApplicationRequestError(404, 'ticket_not_found');
  if (ticket.value.status === 'closed') throw new ApplicationRequestError(409, 'ticket_closed');
  const message = await Message.create({
    id: `${ticketId}:${context.idempotencyKey}`,
    ticketId,
    author: 'agent',
    body: request.input.body,
  });
  return { messageId: message.identity };
});

// What a ticket's thread means for its status: a reply from support answers it, a customer message reopens it.
// The newest message decides, so handlers that run out of order, or twice, leave the same status.
export async function applyMessage(ticketId: string) {
  return Ticket.edit(ticketId, async (ticket) => {
    if (ticket.status === 'closed') return { status: ticket.status };
    const thread = await Message.find({ where: { ticketId }, limit: 100 });
    const newest = thread.map(({ value }) => value).sort((a, b) =>
      a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt)).at(-1);
    const status = !newest || newest.author === 'customer' ? 'open' : 'answered';
    if (ticket.status !== status) await ticket.update({ status });
    return { status };
  });
}

// An event handler: runs after each Message commits, never for one that rolled back. Handlers for different
// messages may run in any order, which is why applyMessage reads the thread instead of trusting this message.
export const TrackStatus = Message.on.create(async function trackStatus(created) {
  await applyMessage(created.value.ticketId);
});

// Escalation: a ticket with no reply from support after a while becomes urgent.
const workflow = application.workflow;

// Steps that change tickets run as this service identity, which may update tickets and nothing else.
const TicketWorker = application.serviceIdentity('ticket-worker');
TicketWorker.can(Ticket.update);

// The decision, in one transaction: only a ticket that is still open and not yet urgent changes.
export async function escalateIfUnanswered(ticketId: string) {
  return Ticket.edit(ticketId, async (ticket) => {
    if (ticket.status !== 'open' || ticket.priority === 'urgent') return { escalated: false };
    await ticket.update({ priority: 'urgent' });
    return { escalated: true };
  });
}

// A step: retried on its own, up to 3 more times, and its result is recorded once it succeeds.
const escalateTicket = workflow(
  'tickets.escalate.v1',
  { input: type({ ticketId: 'string' }), output: type({ escalated: 'boolean' }) },
  { identity: TicketWorker, authority: [Ticket.update.all()], retries: 3, idempotencyKey: (input) => input.ticketId },
  async ({ ticketId }) => escalateIfUnanswered(ticketId),
);

// The durable workflow: wait without holding a worker, then run the step. It survives restarts and redeploys.
const watchTicket = workflow(
  'tickets.watch.v1',
  { input: type({ ticketId: 'string' }), output: type({ escalated: 'boolean' }) },
  async (input, context) => {
    await context.sleep('2m');
    return escalateTicket(input, { idempotencyKey: `${input.ticketId}:escalate` });
  },
);

// One run per ticket. A repeated start with the same key returns the run that already exists.
export async function startWatch(ticketId: string) {
  const run = await watchTicket.start({ ticketId }, { idempotencyKey: ticketId });
  return run.id;
}
Ticket.on.create(async function watchNewTicket(created) {
  await startWatch(created.value.id);
});

export { application, environments };
export const composition = application.composition;
