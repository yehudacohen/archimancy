import { app, Database, IndexStore, TransactionalDatabase } from '@archimancy/archimancy';
import { event, type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
  // Online projections keep their read model in an IndexStore; bind it in the profile.
  profile.provide(IndexStore, IndexStore.valkey());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const workflow = application.workflow;

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  team: text('team'),
  status: text('status').notNull().default('open'),
});
const messages = pgTable('messages', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  author: text('author').notNull(),
  body: text('body').notNull(),
  sentAt: text('sent_at').notNull(),
});
export const database = application.database.bind('support', {
  provider,
  schema: { tickets, messages },
  migrations: { path: './migrations' },
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Message = application.model(messages, { name: 'Message', database });

// 1. React to a committed change: a customer reply reopens its ticket. If the handler fails, its writes to the
//    support database roll back and the event is delivered again.
export const ReopenOnReply = Message.on.create(
  { retry: { maxAttempts: 5, initialDelayMs: 250, maxDelayMs: 10_000, deadLetter: true } },
  async function reopenOnReply(created) {
    if (created.value.author !== 'customer') return;
    await Ticket.update({ identity: created.value.ticketId, patch: { status: 'open' } });
  },
);

// 2. A fact of your own, committed with the write that causes it.
export const TicketRouted = event('tickets.routed.v1', {
  payload: type({ ticketId: 'string', team: 'string', subject: 'string', routedAt: 'string' }),
});
Ticket.update.beforeCommit({}, async function announceRouting(ticket, input, context) {
  if (input.patch.team === undefined || ticket.value.team === null) return;
  TicketRouted.emit({ ticketId: ticket.id, team: ticket.value.team, subject: ticket.value.subject, routedAt: context.now });
});

// 3. A durable, replayable stream of that fact, partitioned by team.
export const RoutedTickets = application.stream(TicketRouted, {
  database,
  retention: { maxAgeSeconds: 14 * 24 * 60 * 60 },
  partitionBy: routed => routed.team,
  authorize: () => false, // server-side consumers only; no client reads or replays it
});

// A step that posts to the team's chat channel. Steps may call other systems; they are retried on their own.
const notifyTeam = workflow(
  'tickets.notify-team.v1',
  { input: type({ ticketId: 'string', team: 'string', subject: 'string' }), output: type({ sent: 'boolean' }) },
  { retries: 3, executionTimeoutSeconds: 30 },
  async ({ ticketId, team, subject }, context) => {
    const response = await fetch(`https://chat.example.com/hooks/${team}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': context.idempotencyKey },
      body: JSON.stringify({ text: `New ticket ${ticketId}: ${subject}` }),
    });
    if (!response.ok) throw new Error(`chat hook answered ${response.status}`);
    return { sent: true };
  },
);

// 4. Process the stream. The event ID keys the step, so a redelivered event sends one message.
export async function notifyRoutedTeam(
  routed: { readonly ticketId: string; readonly team: string; readonly subject: string },
  context: { readonly event: { readonly id: string } },
) {
  await notifyTeam({ ticketId: routed.ticketId, team: routed.team, subject: routed.subject }, { idempotencyKey: context.event.id });
}
export const NotifyRoutedTeam = RoutedTickets.onEvent(
  { budgets: { timeoutMs: 30_000 } },
  notifyRoutedTeam,
);

// 5. Select events from the application's catalog instead of declaring a stream: every Ticket update that
//    closed a ticket.
export const NotifyOnClose = application.events
  .of(Ticket.events.updated)
  .where(fact => fact.detail.changed.includes('status') && fact.detail.current.status === 'closed')
  .onEvent(async function notifyClosed(fact) {
    const ticket = fact.detail.current;
    await notifyTeam({ ticketId: ticket.id, team: ticket.team ?? 'general', subject: `closed: ${ticket.subject}` }, { idempotencyKey: fact.id });
  });
