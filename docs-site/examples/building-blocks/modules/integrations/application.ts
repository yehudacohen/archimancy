import { app, Database, postgres, TransactionalDatabase, trustedContext, type } from '@archimancy/archimancy';
import {
  applicationIntegrationConnectionSummarySchema,
  integrations,
  listApplicationIntegrationConnections,
} from '@archimancy/integrations';
import { customers, messages, messagesRelations, teams, tickets, ticketsRelations } from './schema.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const database = application.database.bind('support', {
  provider,
  schema: { teams, customers, tickets, messages, ticketsRelations, messagesRelations },
  migrations: '../drizzle',
  access: postgres.rls({ context: PrincipalScope, column: 'principalScope', default: 'global' }),
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// One row per connection the inbox wants: what it is for and how far it got. Never the credential itself.
export const { IntegrationConnection } = application.include(integrations);

// A support admin asks to connect team chat. The request starts as `requested`; the server owns every later state.
IntegrationConnection.create.beforeCommit({}, async function admitConnection(connection, input, context) {
  if (!context.principal?.roles?.includes('support-admin')) throw new Error('Connecting a service requires a support admin.');
  if ('state' in input || 'actionRequired' in input || 'lastCheckedAt' in input) throw new Error('Connection state is server-owned.');
  if (connection.value.kind !== 'oauth') throw new Error('Team chat connects through OAuth.');
});

// Your code speaks the vendor's protocol. It reports progress through the connection's state.
export const ConfigureConnection = IntegrationConnection.on.create({
  processor: { replicas: 1, concurrency: 2 },
  retry: { maxAttempts: 5, initialDelayMs: 500, maxDelayMs: 30_000, deadLetter: true },
}, async function configureConnection(created) {
  await IntegrationConnection.update({
    identity: created.identity,
    patch: {
      state: 'configuring',
      actionRequired: 'Finish authorization in the team chat workspace.',
      updatedAt: new Date().toISOString(),
    },
  });
});

// The connections the signed-in admin owns, newest first. The module's query never returns secrets.
export const Connections = IntegrationConnection.view({
  input: type({}),
  output: applicationIntegrationConnectionSummarySchema.array(),
  database,
  authorize: ({ principal }) => principal.roles?.includes('support-admin') ?? false,
  budgets: { maxRows: 100, timeoutMs: 2_000 },
}, async function connections(input, context) {
  return listApplicationIntegrationConnections(input, context, { database, scope: (view) => view.principal.id });
});

application.role('support-admin').can(IntegrationConnection.create, Connections);
