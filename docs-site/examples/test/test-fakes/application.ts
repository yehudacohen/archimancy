import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { event, type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  customerId: text('customer_id').notNull(),
  subject: text('subject').notNull(),
  team: text('team'),
  status: text('status').notNull().default('open'),
});
const messages = pgTable('messages', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  author: text('author').notNull(),
  body: text('body').notNull(),
});
const database = application.database.bind('support', {
  provider,
  schema: { tickets, messages },
  migrations: { path: './migrations' },
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Message = application.model(messages, { name: 'Message', database });

export const TicketRouted = event('tickets.routed.v1', {
  payload: type({ ticketId: 'string', team: 'string', routedAt: 'string' }),
});

// Routes an open ticket to a team in one transaction. A closed ticket stays where it is,
// and routing a ticket to the team it already has changes nothing, so a retry is safe.
export async function routeTicket(ticketId: string, team: string) {
  return Ticket.edit(ticketId, async (ticket, context) => {
    if (ticket.status === 'closed') return { routed: false };
    if (ticket.team === team) return { routed: true };
    await ticket.update({ team });
    TicketRouted.emit({ ticketId, team, routedAt: context.now });
    return { routed: true };
  });
}
