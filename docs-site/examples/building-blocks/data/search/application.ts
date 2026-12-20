import { app, Database, Search, search, TransactionalDatabase } from '@archimancy/archimancy';
import { customers, messages, messagesRelations, teams, tickets, ticketsRelations } from './schema.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  const supportDb = Database.postgres.local();
  profile.provide(TransactionalDatabase.named('support'), supportDb);
  // Search on the same PostgreSQL database. Swap in Search.openSearch() in another profile for a dedicated cluster.
  profile.provide(Search, Search.postgres({ database: supportDb }));
});
const provider = application.inject(TransactionalDatabase.named('support'));

const database = application.database.bind('support', {
  provider,
  schema: { teams, customers, tickets, messages, ticketsRelations, messagesRelations },
  migrations: '../drizzle',
});
export const Customer = application.model(customers, { name: 'Customer', database });
export const Ticket = application.model(tickets, { name: 'Ticket', database });

const customer = Ticket.relations.customer;
if (!customer) throw new Error('Ticket.customer relation is missing.');

// One search document per ticket. The customer's name comes through the relation, so renaming a
// customer re-indexes every ticket that points at them.
export const TicketSearch = Ticket.index(
  'ticket-search',
  search.text(Ticket.subject, { boost: 3 }).as('subject'),
  search.text(search.path<string>(Ticket, customer, Customer.name)).as('customerName'),
  search.facet(Ticket.status).as('status'),
  search.filter(Ticket.teamId).as('teamId'),
  search.filter(Ticket.createdAt).as('createdAt'),
);

// Support agents may search; the index is never written by application code.
application.role('support-agent').can(TicketSearch.search);

export async function findRefundTickets(teamId: string) {
  return TicketSearch.search({
    text: 'refund',
    where: { teamId, status: 'open' },
    facets: ['status'],
    orderBy: TicketSearch.fields.createdAt.desc(),
    limit: 20,
  });
}

export async function summarizeRefundTickets(teamId: string) {
  const result = await findRefundTickets(teamId);
  const subjects = result.hits.map((hit) => hit.document.subject);
  const byStatus = result.facets.status;
  const behind = result.lag.state === 'current' ? 0 : result.lag.changes;
  return { subjects, byStatus, behind };
}
