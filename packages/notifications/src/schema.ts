import {
  field,
  index,
  model,
  pgEnum,
  uniqueIndex,
} from '@archimancy/archimancy/drizzle';
import type { ApplicationNotificationThread } from './index.js';

export const applicationNotificationDeliveryState = pgEnum(
  'archimancy_notification_delivery_state',
  ['pending', 'delivering', 'queued', 'delivered', 'failed', 'unknown'],
);

export const applicationNotificationRequests = model(
  'archimancy_notification_requests',
  {
    id: field.text('id').primaryKey(),
    // The generated command kernel replaces this migration-safe sentinel with
    // the admitted required RLS context before every new insert. Retained rows
    // from the pre-scope schema remain inaccessible until explicitly migrated.
    principalScope: field.text('principal_scope').notNull().default(''),
    idempotencyKey: field.text('idempotency_key').notNull(),
    recipientEmail: field.text('recipient_email').notNull(),
    recipientName: field.text('recipient_name'),
    senderEmail: field.text('sender_email'),
    senderName: field.text('sender_name'),
    replyToEmail: field.text('reply_to_email'),
    replyToName: field.text('reply_to_name'),
    subject: field.text('subject').notNull(),
    text: field.text('text').notNull(),
    html: field.text('html'),
    thread: field.jsonb('thread').$type<ApplicationNotificationThread>(),
    templateId: field.text('template_id'),
    templateVersion: field.text('template_version'),
    tags: field.jsonb('tags').notNull().default({}),
    state: applicationNotificationDeliveryState('state')
      .notNull()
      .default('pending'),
    attempts: field.integer('attempts').notNull().default(0),
    provider: field.text('provider'),
    providerMessageId: field.text('provider_message_id'),
    acceptedAt: field.timestamp('accepted_at', {
      withTimezone: true,
      mode: 'string',
    }),
    lastError: field.text('last_error'),
    createdAt: field.timestamp('created_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
    updatedAt: field.timestamp('updated_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
  },
  table => [
    uniqueIndex('archimancy_notification_requests_scope_idempotency_uidx').on(
      table.principalScope,
      table.idempotencyKey,
    ),
    index('archimancy_notification_requests_state_created_idx').on(
      table.state,
      table.createdAt,
    ),
  ],
  { name: 'NotificationRequest', access: 'required', revision: false },
);

export const applicationNotificationSchema = Object.freeze({
  applicationNotificationRequests,
});
