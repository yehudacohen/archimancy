import { TransactionalDatabase, type } from '@archimancy/archimancy';
import { application } from './app';
import { environments } from './environments';
import { messagesModule } from './features/messages';
import { ticketsModule } from './features/tickets';

// One database. Both modules' tables join it, so all their model commands share one command processor.
const provider = application.inject(TransactionalDatabase.named('support'));
application.database.bind('support', { provider, migrations: '../drizzle' });

const { Ticket } = application.include(ticketsModule);
const { Message } = application.include(messagesModule);

// One HTTP server. Both routes run in its process.
const api = application.http('api');

export const openTicket = api.post('open-ticket', '/tickets', {
  input: type({ subject: 'string > 0' }),
  output: type({ id: 'string' }),
  authorize: () => true,
}, async request => {
  const ticket = await Ticket.create({ id: crypto.randomUUID(), subject: request.input.subject });
  return { id: ticket.value.id };
});

export const addMessage = api.post('add-message', '/messages', {
  input: type({ ticketId: 'string', body: 'string > 0' }),
  output: type({ id: 'string' }),
  authorize: () => true,
}, async request => {
  const message = await Message.create({ id: crypto.randomUUID(), author: 'customer', ...request.input });
  return { id: message.value.id };
});

export { application, environments };
export const composition = application.composition;
