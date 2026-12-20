import { app, Database, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { agentAnswerDefinition, agentOk, defineAgentRefusals } from '@archimancy/mcp';
import { eq } from 'drizzle-orm';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { oryIdentity } from './identity.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
  // MCP OAuth needs one Ory identity provider with Hydra; see identity.ts.
  profile.provide(IdentityProvider, oryIdentity);
});
const provider = application.inject(TransactionalDatabase.named('support'));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  team: text('team'),
  status: text('status').notNull().default('open'),
});
const database = application.database.bind('support', { provider, schema: { tickets }, migrations: { path: './migrations' } });
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// A read an agent can call: one team's open tickets.
export const OpenTickets = Ticket.view({
  input: type({ team: 'string' }),
  output: Ticket.schema.select.array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 50 },
}, function openTickets(input, context) {
  return context.select(Ticket)
    .where((ticket) => ticket.team.eq(input.team).and(ticket.status.eq('open')))
    .orderBy((ticket) => ticket.id.asc());
});

// An agent answer: `ok` with the facts and when they were read, or a typed refusal the agent can act on.
const refusals = defineAgentRefusals({
  'ticket.not-found': 'No ticket with this id is visible to you.',
});
export const TicketStatus = Ticket.view({
  input: type({ ticketId: 'string' }),
  output: type({ ...agentAnswerDefinition, 'ticket?': { id: 'string', status: 'string', 'team?': 'string | null' } }),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 1 },
}, async function ticketStatus(input, context) {
  const [row] = await context.database(database)
    .select({ id: tickets.id, status: tickets.status, team: tickets.team })
    .from(tickets)
    .where(eq(tickets.id, input.ticketId))
    .limit(1);
  if (!row) return refusals.refused('ticket.not-found');
  return agentOk({ evidenceClass: 'observed', asOf: new Date().toISOString() }, { ticket: row });
});

// Each tool's operation is served by exactly one generated gateway; the MCP server routes calls to it.
application.role('triage-agent').can(OpenTickets, TicketStatus, Ticket.update);
application.gateway('inbox', {
  queries: [OpenTickets, TicketStatus],
  commands: [Ticket.update],
  // A command gateway also needs its own check; the role grant above still applies to every call.
  authorizeCommand: ({ principal }) => principal.id.length > 0,
  deployment: { namespace: 'support-inbox' },
});

// The MCP server: tools are existing operations. Scopes bound what a token reaches; roles still decide each call.
export const supportMcp = application.mcp('support', {
  title: 'Support inbox',
  description: 'Read open tickets and route them to a team.',
  scopes: ['tickets:read'],
  tools: [
    { name: 'open_tickets', operation: OpenTickets, title: 'Open tickets', description: "Lists one team's open tickets." },
    { name: 'ticket_status', operation: TicketStatus, title: 'Ticket status', description: 'Reads one ticket.' },
    {
      name: 'route_ticket',
      operation: Ticket.update,
      title: 'Route a ticket',
      description: 'Sets the team of one ticket.',
      scopes: ['tickets:write'],
    },
  ],
  rateLimits: {
    anonymous: { limit: 30, windowSeconds: 60 },
    principal: { limit: 120, windowSeconds: 60 },
    client: { limit: 600, windowSeconds: 60 },
  },
});

export const composition = application.composition;
