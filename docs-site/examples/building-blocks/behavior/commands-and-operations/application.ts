import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { applicationOperationReceiptColumns } from '@archimancy/archimancy/drizzle';
import { integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  team: text('team'),
  status: text('status').notNull().default('open'),
});

// Who works on each ticket. Only ClaimTicket writes it.
const ticketOwners = pgTable('ticket_owners', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  generation: integer('generation').notNull().default(0),
});

// One row per ClaimTicket call: its identity is the call's idempotency key, and it keeps the outcome.
const ticketClaims = pgTable('ticket_claims', {
  id: uuid('id').primaryKey(),
  request: jsonb('request').notNull(),
  previousOwnerId: text('previous_owner_id'),
  ...applicationOperationReceiptColumns({ generation: true, payload: false }),
});

const database = application.database.bind('support', {
  provider,
  schema: { tickets, ticketOwners, ticketClaims },
  migrations: { path: './migrations' },
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const TicketOwner = application.model(ticketOwners, { name: 'TicketOwner', database });
export const TicketClaim = application.model(ticketClaims, { name: 'TicketClaim', database });

// A named domain operation. Callers retry it safely, it can refuse with a typed code,
// and every call's outcome is kept in TicketClaim.
export const ClaimTicket = TicketOwner.operation('claim', {
  input: type({
    request: { ticketId: 'string', ownerId: 'string', expectedGeneration: 'number.integer >= 0' },
    '+': 'reject',
  }),
  record: TicketClaim,
  rejections: ['ticket-closed', 'already-owned'],
  fence: 'request.expectedGeneration',
}, async ({ request }, context) => {
  const owner = await context.target(request.ticketId, current => ({ previousOwnerId: current?.ownerId ?? null }));
  const ticket = await Ticket.get(request.ticketId);
  if (!ticket || ticket.value.status === 'closed') return context.reject('ticket-closed');
  if (owner.value?.ownerId === request.ownerId) return context.reject('already-owned');
  owner.update({ ownerId: request.ownerId });
  return { outcome: 'claimed' };
});

// Call it from server code. Keep claimId: retrying with it returns the same outcome.
export async function claimTicket(claimId: string, ticketId: string, ownerId: string, expectedGeneration: number) {
  const { value } = await ClaimTicket({ id: claimId, request: { ticketId, ownerId, expectedGeneration } });
  return value.outcome === 'rejected' ? value.rejectionCode : value.outcome;
}

// Who may do what. Every operation here is an entry in the operation catalog.
application.role('support-agent').can(Ticket.create, Ticket.update.all(), ClaimTicket);
application.role('triage-agent').can(Ticket.update.all(), ClaimTicket);

// Expose the operations to signed-in clients through the application gateway.
application.gateway('inbox', {
  commands: [Ticket.create, Ticket.update, ClaimTicket],
  authorizeCommand: ({ principal }) => Boolean(principal.id),
});
