// Neutral fixture: one model, one view and one route that reads it, with Local's default providers.
import { app, type } from '@archimancy/archimancy';
import { defineEnvironments } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { pgTable, text } from 'drizzle-orm/pg-core';

const tickets = pgTable('tickets', { id: text('id').primaryKey(), subject: text('subject').notNull() });
const application = app('neutral-query-receiver');
const database = application.database.postgres('main', { schema: { tickets } });
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Open = Ticket.view({
  input: type({}), output: Ticket.schema.select.array(), database,
  authorize: ({ principal }) => principal.id.length > 0, budgets: { maxRows: 10 },
}, function open(_input, context) { return context.select(Ticket).orderBy((ticket) => [ticket.id.asc()]); });
export const openTickets = application.http('api').get('open-tickets', '/tickets', Open);
export const environments = defineEnvironments(application, {
  databases: ['main'],
  identity: { schema: JSON.stringify({ type: 'object', properties: { traits: { type: 'object' } } }), provider: 'deterministic' },
  local: defineLocalRuntime(),
});
export const composition = application.composition;
