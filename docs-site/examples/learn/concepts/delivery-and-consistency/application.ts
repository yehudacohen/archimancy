import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { event, type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  status: text('status').notNull().default('open'),
});
const database = application.database.bind('support', { provider, schema: { tickets } });
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// A versioned fact: a customer replied to a ticket.
export const MessageReceived = event('tickets.message-received.v1', {
  payload: type({ messageId: 'string', ticketId: 'string', body: 'string' }),
});

// A durable stream of that fact. Messages for one ticket share a partition, so they arrive in order.
export const ReceivedMessages = application.stream(MessageReceived, {
  database,
  retention: { maxAgeSeconds: 7 * 24 * 60 * 60 },
  partitionBy: ({ ticketId }) => ticketId,
  authorize: () => false,
});

// Delivery is at least once: a retried or redelivered message runs this again, so the write is safe to repeat.
export const ReopenOnReply = ReceivedMessages.onEvent({
  retry: { maxAttempts: 5, initialDelayMs: 500, maxDelayMs: 30_000, deadLetter: true },
}, async function reopenTicket(message) {
  await Ticket.update({ identity: message.ticketId, patch: { status: 'open' } });
});

export const composition = application.composition;
