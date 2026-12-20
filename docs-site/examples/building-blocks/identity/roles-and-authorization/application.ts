// Who may do what in the support inbox: roles for people, a service identity for the triage agent,
// an OAuth client for another system, and one-time bootstrap of the first admin.
import { type ApplicationQueryPrincipal, app, Database, TransactionalDatabase, type } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  team: text('team'),
  assignee: text('assignee'),
  status: text('status').notNull().default('open'),
});
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const database = application.database.bind('support', { provider, schema: { tickets }, migrations: './migrations' });
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// Roles: named sets of operations. A person holds the roles their identity provider admits.
export const Agent = application.role('agent').can(Ticket.update.all());
export const SupportLead = application.role('support-lead').can(Ticket.update.all(), Ticket.delete.all());

// A query decides who may read it in its authorize callback.
function worksTickets(principal: ApplicationQueryPrincipal): boolean {
  return principal.roles?.some(role => role === 'agent' || role === 'support-lead') === true;
}
export const TicketQueue = Ticket.view({
  input: type({}),
  output: Ticket.schema.select.array(),
  database,
  authorize: ({ principal }) => worksTickets(principal),
  budgets: { maxRows: 100 },
}, function ticketQueue(_input, context) {
  return context.select(Ticket).where(ticket => ticket.status.eq('open')).orderBy(ticket => ticket.id.asc());
});

// A route decides in its authorize callback too; here only a support lead may reassign.
const http = application.http('api', { namespace: 'support-inbox' });
export const reassignTicket = http.post('reassign-ticket', '/tickets/reassign', {
  input: type({ ticketId: 'string', assignee: 'string' }),
  output: type({ ticketId: 'string' }),
  authorize: (_request, context) => context.principal.roles?.includes('support-lead') === true,
}, async request => {
  await Ticket.update({ identity: request.input.ticketId, patch: { assignee: request.input.assignee } });
  return { ticketId: request.input.ticketId };
});

// A service identity: work the application does itself, such as the AI triage agent labelling tickets.
export const TriageAgent = application.serviceIdentity('triage-agent').can(Ticket.update.all());

// An OAuth client: another system calling with a client-credentials token from this exact issuer.
export const BillingSync = application.oauthClient('billing-sync', { issuer: 'https://identity.example.com' })
  .can(Ticket.create.all());

// The first admin: a one-time grant to one exact identity. On Local that is the developer `archimancy dev` signs in.
export const SupportAdmin = application.role('support-admin').can(Ticket.delete.all());
SupportAdmin.bootstrap({
  id: 'identity:deterministic:support-inbox-local-developer',
  kind: 'human',
  issuer: 'archimancy://support-inbox/identity/deterministic',
  subject: 'support-inbox-local-developer',
}, { reason: 'The developer on archimancy dev administers the local inbox.' });

export const composition = application.composition;
