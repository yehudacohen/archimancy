// Version 2 of the support inbox from Deploy to Kubernetes: tickets gain a priority, added by the committed
// migration migrations/0001_ticket_priority.sql. Everything else is unchanged.
import {
  app,
  ContainerRegistry,
  Database,
  EventLog,
  KubernetesCluster,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });

// The profile: what each capability is on your cluster.
export const clusterProfile = application.profile('cluster', (profile) => {
  KubernetesCluster.current({ namespace: 'support-inbox' });
  profile.provide(TransactionalDatabase.named('support'), Database.postgres({
    name: 'support',
    namespace: 'support-inbox',
    instances: 2,
    storage: { size: '10Gi' },
  }));
  profile.provide(EventLog, EventLog.jetStream({ name: 'support-inbox-events', namespace: 'support-inbox' }));
  profile.provide(ContainerRegistry, ContainerRegistry.oci({
    endpoint: ContainerRegistry.origin('https://registry.example.com'),
    repositoryPrefix: 'support-inbox',
    pushCredentials: {
      apiVersion: 'v1',
      kind: 'Secret',
      name: 'registry-push',
      namespace: 'support-inbox',
      dockerConfigJsonKey: '.dockerconfigjson',
    },
    pullSecret: { apiVersion: 'v1', kind: 'Secret', name: 'registry-pull', namespace: 'support-inbox' },
  }));
});

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  status: text('status').notNull().default('open'),
  priority: text('priority').notNull().default('normal'),
});
const messages = pgTable('messages', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  body: text('body').notNull(),
});

const provider = application.inject(TransactionalDatabase.named('support'));
const database = application.database.bind('support', {
  provider,
  schema: { tickets, messages },
  migrations: { path: './migrations' },
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Message = application.model(messages, { name: 'Message', database });

// A customer reply reopens its ticket. This handler runs as its own workload on the cluster.
export const ReopenOnReply = Message.on.create({
  retry: { maxAttempts: 5, initialDelayMs: 500, maxDelayMs: 30_000, deadLetter: true },
}, async function reopenTicket(created) {
  await Ticket.update({ identity: created.value.ticketId, patch: { status: 'open' } });
});

export const composition = application.composition;
