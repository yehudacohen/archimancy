// Tables live in their own module, so generated workloads that capture them import it.
import { authenticatedPrincipalId } from '@archimancy/archimancy/drizzle';
import { boolean, pgTable, text } from 'drizzle-orm/pg-core';

export const entries = pgTable('catalog_entries', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  topic: text('topic').notNull(),
});

export const notes = pgTable('notes', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull().default(authenticatedPrincipalId),
  body: text('body').notNull(),
});

export const lists = pgTable('lists', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull().default(authenticatedPrincipalId),
  title: text('title').notNull(),
  archived: boolean('archived').notNull().default(false),
});
