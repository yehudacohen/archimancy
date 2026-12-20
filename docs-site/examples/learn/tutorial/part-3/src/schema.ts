import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

export const notes = pgTable('notes', {
  id: text('id').primaryKey(),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
});

// A customer's request for help. `team` stays empty until someone routes the ticket.
export const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  customerEmail: text('customer_email').notNull(),
  subject: text('subject').notNull(),
  team: text('team'),
  status: text('status').notNull().default('open'),
  priority: text('priority').notNull().default('normal'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (table) => [index('tickets_status_idx').on(table.status)]);

// One message in a ticket's thread, from the customer or from a support agent.
export const messages = pgTable('messages', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull().references(() => tickets.id),
  author: text('author').notNull(),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
});
