// The support inbox on a Kubernetes cluster, sending traces, metrics and logs to an OpenTelemetry collector.
import {
  app,
  Database,
  EventLog,
  KubernetesCluster,
  Observability,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
export const clusterProfile = application.profile('cluster', (profile) => {
  KubernetesCluster.current({ namespace: 'support-inbox' });
  profile.provide(TransactionalDatabase.named('support'), Database.postgres({ name: 'support', namespace: 'support-inbox' }));
  profile.provide(EventLog, EventLog.jetStream({ name: 'support-inbox-events', namespace: 'support-inbox' }));
  // Where telemetry goes.
  profile.provide(Observability, Observability.otlp({
    endpoint: 'https://otel-collector.observability.svc:4318',
    signals: ['traces', 'metrics', 'logs'],
    authentication: {
      secret: { apiVersion: 'v1', kind: 'Secret', name: 'otlp-credentials' },
      key: 'token',
      header: 'authorization',
    },
  }));
});
const provider = application.inject(TransactionalDatabase.named('support'));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  status: text('status').notNull().default('open'),
});

const messages = pgTable('messages', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  body: text('body').notNull(),
});
const database = application.database.bind('support', { provider, schema: { tickets, messages },
  migrations: { path: './migrations' },
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Message = application.model(messages, { name: 'Message', database });

// A customer reply reopens its ticket. Each delivery becomes one span, linked to the request that saved the reply.
export const ReopenOnReply = Message.on.create({
  retry: { maxAttempts: 5, initialDelayMs: 500, maxDelayMs: 30_000, deadLetter: true },
}, async function reopenTicket(created) {
  await Ticket.update({ identity: created.value.ticketId, patch: { status: 'open' } });
});

export const composition = application.composition;
