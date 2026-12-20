// Two reads with different callers: anyone may list the support teams; only a signed-in person sees tickets.
import { Database, TransactionalDatabase, type } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { application } from './app.js';

const teams = pgTable('teams', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
});
const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  status: text('status').notNull().default('open'),
});

application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const database = application.database.bind('support', { provider, schema: { teams, tickets }, migrations: './migrations' });
export const Team = application.model(teams, { name: 'Team', database });
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// Anonymous: the help form shows which team a customer can write to before anyone signs in.
export const SupportTeams = Team.view({
  input: type({}),
  output: Team.schema.select.array(),
  database,
  authorize: () => true,
  budgets: { maxRows: 50 },
}, function supportTeams(_input, context) {
  return context.select(Team).orderBy(team => team.name.asc());
});
SupportTeams.public({ anonymous: true });

// Signed in: the request must carry a session the identity provider admits as a person.
export const OpenTickets = Ticket.view({
  input: type({}),
  output: Ticket.schema.select.array(),
  database,
  authorize: ({ principal }) => principal.kind === 'human',
  budgets: { maxRows: 50 },
}, function openTickets(_input, context) {
  return context.select(Ticket).where(ticket => ticket.status.eq('open')).orderBy(ticket => ticket.id.asc());
});

export { application };
export const composition = application.composition;
