import { field, model } from '@archimancy/archimancy/drizzle';

/**
 * Authoritative relational schema for editorial posts.
 * Drizzle remains the schema and migration authority; Archimancy binds
 * commands, lifecycle events, projections, and views directly onto it.
 */
export const posts = model('posts', {
  id: field.text('id').primaryKey(),
  body: field.text('body').notNull(),
  state: field.text('state').notNull().default('draft'),
  publishedAt: field.timestamp('published_at', { withTimezone: true, mode: 'string' }),
});
