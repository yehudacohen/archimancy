import { app, Database, TransactionalDatabase, type } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });

// The capability the program depends on: a transactional database named `support`.
const SupportDatabase = TransactionalDatabase.named('support');

// Each profile injects a concrete implementation of that capability.
application.profile('local', profile => {
  profile.provide(SupportDatabase, Database.postgres.local());
});
application.profile('kubernetes', profile => {
  profile.provide(SupportDatabase, Database.postgres({ instances: 3, storage: { size: '50Gi' } }));
});

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  status: text('status').notNull().default('open'),
});

// The program asks for the capability; it never names PostgreSQL, a container or a cluster.
const database = application.database.bind('support', {
  provider: application.inject(SupportDatabase),
  schema: { tickets },
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// The handler: the same code under both profiles.
const http = application.http('api', { namespace: 'support-inbox' });
export const openTicket = http.post('open-ticket', '/tickets', {
  input: type({ subject: 'string > 0', body: 'string > 0' }),
  output: type({ id: 'string' }),
  authorize: () => true,
}, async request => {
  const ticket = await Ticket.create({ id: crypto.randomUUID(), ...request.input });
  return { id: ticket.value.id };
});

export const composition = application.composition;
