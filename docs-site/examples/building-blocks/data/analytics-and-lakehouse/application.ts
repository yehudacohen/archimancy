import { app, Database, Lakehouse, LakehouseDataset, LakehouseQuery, TransactionalDatabase } from '@archimancy/archimancy';
import type { ApplicationLakehouseRowExpression } from '@archimancy/archimancy';
import { event, type } from '@archimancy/archimancy/dsl';
import { customers, messages, messagesRelations, teams, tickets, ticketsRelations } from './schema.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const database = application.database.bind('support', {
  provider,
  schema: { teams, customers, tickets, messages, ticketsRelations, messagesRelations },
  migrations: '../drizzle',
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// A domain fact, recorded in the same transaction that closes the ticket.
export const TicketClosed = event('tickets.closed.v1', {
  payload: type({ ticketId: 'string', teamId: 'string', openedAt: 'string', closedAt: 'string' }),
});

export async function closeTicket(ticketId: string) {
  return Ticket.edit(ticketId, async (ticket, context) => {
    if (ticket.status === 'closed') return { closed: false };
    await ticket.update({ status: 'closed' });
    TicketClosed.emit({ ticketId, teamId: ticket.teamId ?? 'unassigned', openedAt: ticket.createdAt, closedAt: context.now });
    return { closed: true };
  });
}

// The history the program keeps, and the queries that read it. Each target selects the real store.
export const Resolutions = LakehouseDataset.named('ticket-resolutions');
export const ResolutionQueries = LakehouseQuery.named('ticket-resolutions');
application.provide(Resolutions)
  .local(() => Lakehouse.duckdbDataset({ root: '.archimancy/state/lakehouse/ticket-resolutions', schemaRevision: 'v1' }));
application.provide(ResolutionQueries)
  .local(() => Lakehouse.duckdbQueries({ maximumRows: 1_000 }));

// Publish every TicketClosed event as one immutable row, partitioned by team and month.
const ResolutionRow = type({ ticketId: 'string', teamId: 'string', openedAt: 'string', closedAt: 'string' });
type Resolution = typeof ResolutionRow.infer;
export const ResolutionPublication = TicketClosed.publish(
  Resolutions,
  ResolutionRow,
  function appendResolution(closed, output) {
    return output.append(closed);
  },
).partitionBy((row) => ({ teamId: row.teamId, month: row.closedAt.slice(0, 7) }));

// Read one team's history, newest first, one page at a time from a pinned snapshot.
export const TeamResolutions = application.query('tickets.resolutions.v1', {
  input: type({ teamId: 'string', 'cursor?': 'string' }),
  output: type({ snapshot: 'string', rows: ResolutionRow.array(), 'cursor?': 'string', scannedBytes: 'number.integer >= 0' }),
  database,
  reads: [Ticket],
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 100, timeoutMs: 15_000 },
  run: async ({ input }) => {
    const result = await ResolutionQueries.query({
      dataset: Resolutions,
      where: (row: ApplicationLakehouseRowExpression<Resolution>) => row.teamId.eq(input.teamId),
      orderBy: (row: ApplicationLakehouseRowExpression<Resolution>) => [row.closedAt.desc(), row.ticketId.asc()],
      page: { size: 100, ...(input.cursor ? { cursor: input.cursor } : {}) },
      timeout: '10s',
    });
    return {
      snapshot: result.snapshot,
      rows: result.rows,
      ...(result.cursor ? { cursor: result.cursor } : {}),
      scannedBytes: result.scannedBytes,
    };
  },
});
