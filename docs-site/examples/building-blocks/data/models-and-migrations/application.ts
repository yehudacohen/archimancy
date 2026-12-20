import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { customers, messages, messagesRelations, teams, tickets, ticketsRelations } from './schema.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });

// The program names the database it needs; each environment supplies the real one.
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));

// Bind the schema and its committed migrations to that database. The path is relative to this file.
export const database = application.database.bind('support', {
  provider,
  schema: { teams, customers, tickets, messages, ticketsRelations, messagesRelations },
  migrations: '../drizzle',
});

// Promote each table into a model. The model is the same object as the Drizzle table.
export const Team = application.model(teams, { name: 'Team', database });
export const Customer = application.model(customers, { name: 'Customer', database });
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Message = application.model(messages, { name: 'Message', database });

// Ordinary functions use the conventional operations every model has.
export async function openTicket(input: { customerId: string; subject: string; body: string }) {
  const ticket = await Ticket.create({ id: crypto.randomUUID(), customerId: input.customerId, subject: input.subject });
  await Message.create({ id: crypto.randomUUID(), ticketId: ticket.identity, author: input.customerId, body: input.body });
  return ticket.identity;
}

export async function assignTicket(ticketId: string, teamId: string) {
  await Ticket.update({ identity: ticketId, patch: { teamId } });
}

// Model.edit opens one transaction on the row: read it, check it, change it.
export async function closeTicket(ticketId: string) {
  return Ticket.edit(ticketId, async (ticket) => {
    if (ticket.status === 'closed') return { closed: false };
    await ticket.update({ status: 'closed' });
    return { closed: true };
  });
}
