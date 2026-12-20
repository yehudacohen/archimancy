// The module's table. `model` returns a Drizzle table, so migrations and relations work as usual.
// Export each table at the top level: drizzle-kit finds only top-level exports.
import { field, index, model } from '@archimancy/archimancy/drizzle';

export const cannedReplies = model('canned_replies', {
  id: field.text('id').primaryKey(),
  team: field.text('team').notNull(),
  title: field.text('title').notNull(),
  body: field.text('body').notNull(),
}, table => [index('canned_replies_team_idx').on(table.team)], { name: 'CannedReply' });
