import { app, Database, QueryConsistency, TransactionalDatabase } from '@archimancy/archimancy';
import { event, type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const workflow = application.workflow;

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  team: text('team'),
  status: text('status').notNull().default('open'),
  closedAt: text('closed_at'),
});
export const database = application.database.bind('support', { provider, schema: { tickets }, migrations: { path: './migrations' } });
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// A fact committed with the write that closes a ticket.
export const TicketClosed = event('tickets.closed.v1', {
  payload: type({ ticketId: 'string', team: 'string', closedAt: 'string' }),
});
Ticket.update.beforeCommit({}, async function recordClosing(ticket, input, context) {
  if (input.patch.status !== 'closed') return;
  ticket.patch({ spec: { closedAt: context.now } });
  TicketClosed.emit({ ticketId: ticket.id, team: ticket.value.team ?? 'general', closedAt: context.now });
});

export const ClosedTickets = application.stream(TicketClosed, {
  database,
  retention: { maxAgeSeconds: 7 * 24 * 60 * 60 },
  partitionBy: closed => closed.team,
  authorize: () => false,
});

// A step that appends rows to the reporting warehouse. The batch ID keys it, so a retried batch is stored once.
const appendToWarehouse = workflow(
  'reports.append-closed-tickets.v1',
  {
    input: type({ batchId: 'string', rows: type({ ticketId: 'string', team: 'string', closedAt: 'string' }).array() }),
    output: type({ appended: 'number' }),
  },
  { retries: 3, executionTimeoutSeconds: 60, idempotencyKey: input => input.batchId },
  async ({ batchId, rows }) => {
    const response = await fetch('https://warehouse.example.com/v1/tables/closed_tickets/rows', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': batchId },
      body: JSON.stringify(rows),
    });
    if (!response.ok) throw new Error(`warehouse answered ${response.status}`);
    return { appended: rows.length };
  },
);

// 1. Stream batches: up to 200 closed tickets of one team per batch, four teams at a time.
export async function exportClosedTickets(batch: {
  readonly id: string;
  readonly events: readonly { readonly value: { readonly ticketId: string; readonly team: string; readonly closedAt: string } }[];
}) {
  await appendToWarehouse({ batchId: batch.id, rows: batch.events.map(event => event.value) });
}
export const ExportClosedTickets = ClosedTickets.onBatch(
  {
    batch: { maxItems: 200, maxBytes: '256KiB', maxWait: '5s' },
    ordering: 'partition',
    concurrency: 4,
    retry: { maxAttempts: 5, deadLetter: true },
  },
  exportClosedTickets,
);

// 2. Query batches: a finite, ordered set of rows, processed as a resumable job.
export const OpenTicketsForTeam = Ticket.query(
  {
    input: type({ team: 'string' }),
    output: Ticket.schema.select.array(),
    database,
    authorize: () => true,
  },
  function openTicketsForTeam(input, context) {
    return context
      .select(Ticket)
      .where(ticket => ticket.team.eq(input.team))
      .orderBy(ticket => ticket.id.asc());
  },
);

export const ReindexTeam = OpenTicketsForTeam.onBatch(
  {
    batch: { maxItems: 100 },
    concurrency: 2,
    consistency: QueryConsistency.repeatableSnapshot,
    retries: 2,
    timeout: '30m',
  },
  async function reindexTickets(batch) {
    const response = await fetch('https://search.example.com/v1/indexes/tickets/documents', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'idempotency-key': batch.window.id },
      body: JSON.stringify(batch.items),
    });
    if (!response.ok) throw new Error(`search index answered ${response.status}`);
  },
);

// Start one reindex run. The run survives its caller: keep its reference to read progress or the result later.
export async function reindexTeam(team: string) {
  const run = await ReindexTeam.start({ team });
  return run.reference;
}
