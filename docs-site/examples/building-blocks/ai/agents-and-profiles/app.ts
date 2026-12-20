// The support inbox: its database, its models and a development identity. The agent pages build on this file.
import { AI } from '@archimancy/ai';
import { app, Database, IdentityProvider, postgres, TransactionalDatabase, trustedContext, type } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
  profile.provide(AI, AI.deterministic({
    fixture: { response: 'Routed to billing.', tool: { input: { identity: 't-1', patch: { team: 'billing' } } } },
  }));
});
const provider = application.inject(TransactionalDatabase.named('support'));
// A fixed signed-in support lead for development. Production profiles bind a real identity provider.
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter',
  application: 'support-inbox',
  subject: 'lead-1',
  catalogRevision: 'dev',
  authorityRevision: 'dev',
  roles: ['support-lead'],
}));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  team: text('team'),
  status: text('status').notNull().default('open'),
});
const replies = pgTable('replies', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  body: text('body').notNull(),
  status: text('status').notNull().default('draft'),
  decidedBy: text('decided_by'),
});
export const database = application.database.bind('support', {
  provider,
  schema: { tickets, replies },
  migrations: { path: './migrations' },
  // Module tables such as agent profiles are scoped rows: PostgreSQL row-level security enforces the scope.
  access: postgres.rls({
    context: trustedContext('principalScope', { schema: type('string') }),
    column: 'principalScope',
    default: 'global',
  }),
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Reply = application.model(replies, { name: 'Reply', database });
