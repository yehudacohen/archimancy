import { TransactionalDatabase, type } from '@archimancy/archimancy';
import { application } from './app';
import { environments } from './environments';
import { tickets } from './schema';

// The program asks for a transactional database named `main`; each environment's profile supplies the real one.
const provider = application.inject(TransactionalDatabase.named('main'));
const database = application.database.bind('main', { provider, schema: { tickets }, migrations: '../drizzle' });
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// A live view: every ticket that is not closed, newest first. A client that subscribes gets the new answer
// after each committed change to a ticket.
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

const http = application.http('api', { namespace: 'my-app-system' });
export const listTickets = http.get('list-tickets', '/tickets', Inbox);

// A customer opens a ticket. The id comes from the request's idempotency key, so a retry writes the same row.
export const openTicket = http.post('open-ticket', '/tickets', {
  input: type({ customerEmail: 'string.email', subject: 'string > 0' }),
  output: type({ id: 'string' }),
  authorize: (_request, context) => context.principal.id.length > 0,
}, async (request, context) => {
  const ticket = await Ticket.create({
    id: `t-${context.idempotencyKey}`,
    customerEmail: request.input.customerEmail,
    subject: request.input.subject,
  });
  return { id: ticket.identity };
});

export { application, environments };
export const composition = application.composition;
