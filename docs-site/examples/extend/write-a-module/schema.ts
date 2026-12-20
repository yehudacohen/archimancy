import { pgTable, text } from 'drizzle-orm/pg-core';

export const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  team: text('team'),
});

// The module's tables, re-exported so `bun run db:generate` writes their migration.
export * from './features/canned-replies/schema.js';
