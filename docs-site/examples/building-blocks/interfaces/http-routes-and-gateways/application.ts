import { app, Database, ApplicationRequestError, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { customers, messages, messagesRelations, teams, tickets, ticketsRelations } from './schema.js';

// The client transport is served under /api, so no framework path appears in public URLs.
export const application = app('support-inbox', { namespace: 'support-inbox', publicRoutes: { basePath: '/api' } });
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

// A view: one team's open tickets. Its authorize rule is the only access rule, wherever it is served.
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

// One HTTP server for the product's API. Each route is an operation with its own id.
const http = application.http('api', { namespace: 'support-inbox' });

// GET /inbox serves the view's snapshot. It reuses the view's authorization; it creates no new operation.
export const readInbox = http.get('team-inbox', '/inbox', TeamInbox);

// POST /tickets/:ticketId/replies adds an agent's reply. Callers send an idempotency-key header,
// so a retried request adds one message, not two.
export const replyToTicket = http.post('reply-to-ticket', '/tickets/:ticketId/replies', {
  input: type({ body: 'string > 0' }),
  output: type({ messageId: 'string' }),
  authorize: (_request, context) => context.principal.id.length > 0,
}, async (request, context) => {
  const ticketId = request.params.ticketId ?? '';
  const ticket = await Ticket.get(ticketId);
  if (!ticket) throw new ApplicationRequestError(404, 'ticket_not_found');
  if (ticket.value.status === 'closed') throw new ApplicationRequestError(409, 'ticket_closed');
  // The idempotency key names this request, so the message id is the same on every retry.
  const message = await Message.create({
    id: `${ticketId}:${context.idempotencyKey}`,
    ticketId,
    author: context.principal.id,
    body: request.input.body,
  });
  return { messageId: message.identity };
});

// The application gateway carries the browser client's queries and model commands.
application.gateway('inbox', {
  queries: [TeamInbox],
  commands: [Ticket.update],
  authorizeCommand: ({ principal }) => principal.id.length > 0,
});
