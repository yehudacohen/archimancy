// Neutral fixture: one authored public gateway (anonymous and signed-in reads, a command), an internal gateway
// with commands and authorizeCommand, an MCP agent interface over the internal operations, and an HTTP server
// whose POST query is also exported from the entrypoint, so it is published to browsers. Profile `local` keeps
// the authored placement; `local-partitioned` selects a layout that partitions the anonymous reads off the
// public gateway into their own workload.
import { app, type ApplicationAssemblyProfileBuilder, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-partitioned-publication', { namespace: 'neutral-partition-system' });
const identity = IdentityProvider.fromEvidence(async (request: Request) => {
  if (request.headers.get('x-neutral-identity') !== 'neutral-user') return undefined;
  const evidence: NonNullable<Awaited<ReturnType<Parameters<typeof IdentityProvider.fromEvidence>[0]>>> = {
    kind: 'provider-identity-evidence', principal: { id: 'neutral-user', kind: 'human', authenticationMethod: 'fixture-header',
      audience: ['neutral-partitioned-publication'], identity: { id: 'fixture:neutral-user', kind: 'human', issuer: 'neutral-partition', subject: 'neutral-user' } },
    trustedContext: { workspace: 'neutral-workspace' },
  };
  return evidence;
});
application.provide(IdentityProvider, identity);
const native = Database.postgres.local({ context: 'inert-daemon' });
const provider = application.provide(TransactionalDatabase, native);
const events = EventLog.jetStream({ name: 'neutral-partition-events', namespace: 'neutral-partition-system', storageSize: '1Gi' });

const catalogItems = pgTable('partition_catalog_items', { id: text('id').primaryKey(), title: text('title').notNull() });
const holdings = pgTable('partition_holdings', { id: text('id').primaryKey(), owner: text('owner').notNull() });
const tickets = pgTable('partition_tickets', { id: text('id').primaryKey(), status: text('status').notNull() });
const ledger = application.database.bind('application', { provider, schema: { catalogItems, holdings, tickets } });
export const CatalogItem = application.model(catalogItems, { name: 'PartitionCatalogItem', database: ledger });
export const Holding = application.model(holdings, { name: 'PartitionHolding', database: ledger });
const Ticket = application.model(tickets, { name: 'PartitionTicket', database: ledger });
const signedIn = ({ principal }: { readonly principal: { readonly identity?: { readonly subject?: string } } }) =>
  principal.identity?.subject === 'neutral-user';

export const CatalogPage = application.query('neutral.partition.catalog.v1', {
  input: type({}), output: CatalogItem.schema.select.array(), database: ledger, reads: [CatalogItem],
  authorize: () => true,
  run: async ({ context }) => context.database(ledger).select().from(CatalogItem),
}).public({ anonymous: true });
export const HoldingsPage = application.query('neutral.partition.holdings.v1', {
  input: type({}), output: Holding.schema.select.array(), database: ledger, reads: [Holding],
  authorize: signedIn,
  run: async ({ context }) => context.database(ledger).select().from(Holding),
}).public();
application.gateway('public', {
  visibility: 'public', basePath: '/__archimancy/v1/queries',
  deployment: { namespace: 'neutral-partition-system', cursorSecret: { name: 'neutral-partition-cursors', key: 'key' } },
  queries: [CatalogPage, HoldingsPage],
  commands: [Holding.create],
  authorizeCommand: signedIn,
});

// Internal operator operations: their own gateway with commands, and an MCP agent interface over them.
const TicketQueue = application.query('neutral.partition.ticket-queue.v1', {
  input: type({}), output: Ticket.schema.select.array(), database: ledger, reads: [Ticket],
  authorize: signedIn,
  run: async ({ context }) => context.database(ledger).select().from(Ticket),
});
application.gateway('operations', {
  visibility: 'internal',
  deployment: { namespace: 'neutral-partition-system', cursorSecret: { name: 'neutral-operations-cursors', key: 'key' } },
  queries: [TicketQueue],
  commands: [Ticket.create],
  authorizeCommand: signedIn,
});
export const OperationsAgentInterface = application.mcp('operations-tools', {
  tools: [Ticket.create],
  resource: 'https://operations.example.test/mcp',
  audience: 'https://operations.example.test/mcp',
});

// A signed-in console read served over HTTP, which the entrypoint also exports for the browser.
export const TicketDirectory = Ticket.view({
  input: type({}), output: Ticket.schema.select.array(), database: ledger, authorize: signedIn,
}, async function listTickets(_input, context) {
  return context.database(ledger).select().from(Ticket);
});
application.http('operator-console').postQuery('read-tickets', '/operator/tickets', TicketDirectory);

const providers = (profile: ApplicationAssemblyProfileBuilder) => {
  profile.provide(TransactionalDatabase, native);
  profile.provide(IdentityProvider, identity);
  profile.provide(EventLog, events);
};
application.profile('local', providers);
application.profile('local-partitioned', profile => {
  providers(profile);
  profile.defaults({ layout: {
    http: [{ name: 'public-reads', reason: 'authority', note: 'anonymous reads hold only their read grants',
      members: [{ gateway: 'public', queries: 'anonymous' }] }],
  } });
});

export const composition = application.composition;
