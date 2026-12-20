import { app, Database, postgres, TransactionalDatabase, trustedContext } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { applicationNotificationRequests, NotificationDelivery, notifications } from '@archimancy/notifications';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { localDelivery } from './delivery.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
// The database and mail transport are providers each profile selects. Local captures mail instead of sending it.
application.profile('local', profile => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
  profile.provide(NotificationDelivery.named('transactional'), localDelivery);
});
const provider = application.inject(TransactionalDatabase.named('support'));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  customerEmail: text('customer_email').notNull(),
  subject: text('subject').notNull(),
});

// Notification requests are stored per principal scope, enforced by PostgreSQL row-level security.
const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
const database = application.database.bind('support', {
  provider,
  schema: { tickets, applicationNotificationRequests },
  migrations: { path: './migrations' },
  access: postgres.rls({ context: PrincipalScope, column: 'principalScope', default: 'global' }),
});
const Ticket = application.model(tickets, { name: 'Ticket', database });

export const Notifications = application.include(notifications);

// Acknowledge every new ticket by email. The key makes a redelivered event request the same email once.
Ticket.on.create(async function acknowledgeTicket(created) {
  await Notifications.request({
    id: `ticket-received:${created.value.id}`,
    idempotencyKey: `ticket-received:${created.value.id}`,
    recipient: { email: created.value.customerEmail },
    content: {
      subject: `We received your request: ${created.value.subject}`,
      text: `Thanks for writing in. Your ticket number is ${created.value.id}; reply to this email to add details.`,
    },
    template: { id: 'ticket-received', version: 'v1' },
    tags: { kind: 'ticket-received' },
  });
});

export const composition = application.composition;
