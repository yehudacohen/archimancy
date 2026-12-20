import { app, Database, TransactionalDatabase, type } from '@archimancy/archimancy';
import { defineOperatorMcpSurface, operationsOverview } from '@archimancy/operations-ui';
import { eq } from 'drizzle-orm';
import { customers, messages, teams, tickets } from './schema.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const database = application.database.bind('support', { provider, schema: { teams, customers, tickets, messages } });
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// The operations snapshot: providers, workflows, gateways and the redacted audit trail.
// Only the `application-operator` role may read it.
export const Operations = application.include(operationsOverview);

// An operator read: tickets stuck open, without their message bodies.
export const StuckTickets = Ticket.view({
  input: type({ 'limit?': '1 <= number.integer <= 100' }),
  output: type({ id: 'string', subject: 'string', status: 'string' }).array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
}, async function listStuckTickets(input, context) {
  return context.database(database)
    .select({ id: tickets.id, subject: tickets.subject, status: tickets.status })
    .from(tickets)
    .where(eq(tickets.status, 'open'))
    .limit(input.limit ?? 25);
});

// An operator command: each call waits until the signed-in operator approves that exact call.
export const ForceCloseTicket = Ticket.update.requireApproval({
  message: 'Closes a customer ticket on the operator surface.',
  expiresIn: '15m',
});

// Two internal MCP servers and a console bridge, all behind one internal gateway.
export const operatorSurface = defineOperatorMcpSurface(application, {
  reads: [StuckTickets],
  commands: [ForceCloseTicket],
  readOnlyServer: { path: '/operator/mcp/read' },
  approvalGatedServer: { path: '/operator/mcp/mutate' },
  consoleBasePath: '/operator/console',
});
