import { app, Database, defineApplicationCapabilityImplementation, EventLog, event, postgres, TransactionalDatabase, trustedContext, type } from '@archimancy/archimancy';
import { applicationNotificationRequests, LocalNotificationDelivery, NotificationDelivery, notifications } from '@archimancy/notifications';
import { integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

export const application = app('retained-notification-participant');
const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres({
  name: 'primary', clusterName: 'records-db', namespace: 'records-system',
  database: 'records', instances: 1, storage: { size: '2Gi' },
}));
application.defaults({ database: provider });
application.provide(EventLog, EventLog.jetStream({ name: 'records-events', namespace: 'records-system' }));
const delivery = defineApplicationCapabilityImplementation(NotificationDelivery, {
  provider: { package: '@archimancy/notifications', export: 'LocalNotificationDelivery.inspectable', version: '0.1.0' },
  runtimeAdapter: '@archimancy/notifications/runtime', readiness: 'archimancy.notifications.local.readiness/v1alpha1',
  lifecycle: 'application', migration: 'archimancy.notifications.local.migration/v1alpha1',
  evidence: ['LocalNotificationDelivery.inspectable.conformance'], maturity: 'stable',
  configuration: { provider: 'local', kind: 'local-inspectable', mode: 'inspectable' }, value: LocalNotificationDelivery.inspectable(),
});
application.profile('starter', selected => selected.provide(NotificationDelivery.named('transactional'), delivery));
const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
const legacy = pgTable('retained_request_sources', {
  id: text('id').primaryKey(), idempotencyKey: text('idempotency_key').notNull(),
  principalScope: text('principal_scope').notNull(),
  recipientEmail: text('recipient_email').notNull(), subject: text('subject').notNull(),
  text: text('text').notNull(), state: text('state').notNull(),
  attempts: integer('attempts').notNull().default(0), provider: text('provider'), providerMessageId: text('provider_message_id'),
  original: jsonb('original').notNull(), createdAt: timestamp('created_at', { withTimezone: true, mode: 'string', precision: 6 }).notNull(),
});
const database = application.database.bind('records', { provider, schema: { legacy, applicationNotificationRequests },
  access: postgres.rls({ context: PrincipalScope, column: 'principalScope', default: 'required' }),
});
const Request = application.model(applicationNotificationRequests, { name: 'NotificationRequest', database });
const Legacy = application.model(legacy, { name: 'RetainedRequestSource', database });
const Notifications = application.include(notifications);
const RetainedRequest = event('notification.retained.v1', { payload: type({ id: 'string', idempotencyKey: 'string' }) });

// Validate correspondence in the actual request's transaction. A caller must
// not await a NEW command result from another model's beforeCommit callback.
Request.create.beforeCommit({ events: [RetainedRequest] }, async function preservePendingRequest(request, _input, context) {
  const original = await Legacy.get(request.identity);
  if (!original) throw new Error('Retained request source is unavailable in the admitted private scope.');
  if (original.value.state !== 'pending') throw new Error('Uncorroborated retained outcome refuses recovery.');
  if (original.value.attempts !== 0 || original.value.provider || original.value.providerMessageId) {
    throw new Error('Uncorroborated retained provider outcome refuses recovery.');
  }
  if (request.value.state !== 'pending' || request.value.attempts !== 0
    || request.value.provider || request.value.providerMessageId || request.value.acceptedAt || request.value.lastError) {
    throw new Error('Retained request cannot fabricate a provider attempt or outcome.');
  }
  if (request.value.idempotencyKey !== original.value.idempotencyKey
    || request.value.recipientEmail !== original.value.recipientEmail
    || request.value.subject !== original.value.subject || request.value.text !== original.value.text) {
    throw new Error('Retained request identity/key/content mismatch refuses recovery.');
  }
  if (context.recoverySource) {
    const payload = { id: request.identity, idempotencyKey: request.value.idempotencyKey };
    const corruption = request.value.tags && Reflect.get(request.value.tags, 'corruptEventContract');
    if (corruption === 'name' || corruption === 'version') {
      context.recoverFact({ ...RetainedRequest,
        name: corruption === 'name' ? 'a.different.contract' : RetainedRequest.name,
        version: corruption === 'version' ? 'v999' : RetainedRequest.version,
      }, payload, context.recoverySource);
    } else context.recoverFact(RetainedRequest, payload, context.recoverySource);
  }
});
Legacy.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function recoverPendingRequest(created) {
  await Notifications.request({
    id: created.value.id, idempotencyKey: created.value.idempotencyKey,
    recipient: { email: created.value.recipientEmail },
    content: { subject: created.value.subject, text: created.value.text },
  });
});
application.role('migration-administrator').can(Request.create.all());
export function fixtureRelationalSchema() { return { legacy, applicationNotificationRequests }; }
export const composition = application.composition;
