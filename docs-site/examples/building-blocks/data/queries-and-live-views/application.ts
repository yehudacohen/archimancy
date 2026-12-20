import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { count, desc, eq } from 'drizzle-orm';
import { customers, messages, messagesRelations, teams, tickets, ticketsRelations } from './schema.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const database = application.database.bind('support', {
  provider,
  schema: { teams, customers, tickets, messages, ticketsRelations, messagesRelations },
  migrations: '../drizzle',
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Message = application.model(messages, { name: 'Message', database });

// A live view: one team's open tickets, newest first. Clients that subscribe get the new answer after
// every committed change to a ticket.
export const TeamInbox = Ticket.view({
  input: type({ teamId: 'string' }),
  output: Ticket.schema.select.array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 100 },
}, function teamInbox(input, context) {
  return context.select(Ticket)
    .where((ticket) => ticket.teamId.eq(input.teamId).and(ticket.status.eq('open')))
    .orderBy((ticket) => [ticket.createdAt.desc(), ticket.id.asc()]);
});

// A view written with Drizzle, for reads the selection builder does not express.
export const TicketThread = Message.view({
  input: type({ ticketId: 'string' }),
  output: type({ id: 'string', author: 'string', body: 'string', createdAt: 'string' }).array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 200, timeoutMs: 2_000 },
}, async function ticketThread(input, context) {
  return context.database(database)
    .select({ id: messages.id, author: messages.author, body: messages.body, createdAt: messages.createdAt })
    .from(messages)
    .where(eq(messages.ticketId, input.ticketId))
    .orderBy(desc(messages.createdAt))
    .limit(200);
});

// A one-shot query. A selection query can also be processed in resumable batches with onBatch.
export const UnassignedTickets = Ticket.query({
  input: type({}),
  output: Ticket.schema.select.array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 500 },
}, function unassignedTickets(_input, context) {
  return context.select(Ticket)
    .where((ticket) => ticket.status.eq('open'))
    .orderBy((ticket) => ticket.id.asc());
});

// A read across models, with an id you choose. Changes to either model invalidate it.
export const TicketsByCustomer = application.query('tickets.by-customer.v1', {
  input: type({ customerId: 'string' }),
  output: type({ id: 'string', subject: 'string', status: 'string', messages: 'number' }).array(),
  database,
  reads: [Ticket, Message],
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 50 },
  run: async ({ input, context }) => {
    const rows = await context.database(database)
      .select({ id: tickets.id, subject: tickets.subject, status: tickets.status, messages: count(messages.id) })
      .from(tickets)
      .leftJoin(messages, eq(messages.ticketId, tickets.id))
      .where(eq(tickets.customerId, input.customerId))
      .groupBy(tickets.id)
      .limit(50);
    return rows;
  },
});

// Read the inbox over HTTP: GET /inbox returns the view's snapshot.
const http = application.http('api', { namespace: 'support-inbox' });
export const readInbox = http.get('team-inbox', '/inbox', TeamInbox);
