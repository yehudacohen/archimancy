// Neutral fixture: an application that declares its operator surface with defineOperatorMcpSurface the way a real
// application does. It has an identity provider, a transactional database, an operator read, an approval-gated
// operator command, and a durable operator action: an approval-gated request command whose committed create starts
// a workflow (the documented pattern for durable operator actions). Both Admin MCP servers carry their canonical
// OAuth resource, so the hosted compiler can emit them.
import { app, Database, EventLog, IdentityProvider, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
// The block is imported from source so discovery compiles this change, whatever `node_modules` links to.
import { defineOperatorMcpSurface } from '../../../src/operator-mcp-surface.js';

export const application = app('neutral-operator-surface', { namespace: 'neutral-operator-system' });
const identity = IdentityProvider.fromEvidence(async (request: Request) => {
  if (request.headers.get('x-neutral-identity') !== 'neutral-operator') return undefined;
  const evidence: NonNullable<Awaited<ReturnType<Parameters<typeof IdentityProvider.fromEvidence>[0]>>> = {
    kind: 'provider-identity-evidence', principal: { id: 'neutral-operator', kind: 'human', authenticationMethod: 'fixture-header',
      audience: ['neutral-operator-surface'], roles: ['application-operator'],
      identity: { id: 'fixture:neutral-operator', kind: 'human', issuer: 'neutral-operator', subject: 'neutral-operator' } },
    trustedContext: { workspace: 'neutral-workspace' },
  };
  return evidence;
});
application.provide(IdentityProvider, identity);
const native = Database.postgres.local({ context: 'inert-daemon' });
const provider = application.provide(TransactionalDatabase, native);
const engine = WorkflowEngine.hatchet({ name: 'neutral-operator-engine', namespace: 'neutral-operator-system', mode: 'stack' });
application.provide(WorkflowEngine, engine);
const events = EventLog.jetStream({ name: 'neutral-operator-events', namespace: 'neutral-operator-system', storageSize: '1Gi' });
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, native);
  profile.provide(IdentityProvider, identity);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, WorkflowGateway.local());
  profile.provide(EventLog, events);
});

const sources = pgTable('operator_sources', { id: text('id').primaryKey(), status: text('status').notNull() });
const requests = pgTable('operator_refresh_requests', { id: text('id').primaryKey(), sourceId: text('source_id').notNull(), status: text('status').notNull() });
const database = application.database.bind('operator', { provider, schema: { sources, requests } });
export const Source = application.model(sources, { name: 'OperatorSource', database });
export const RefreshRequest = application.model(requests, { name: 'OperatorRefreshRequest', database });

export const ListSources = Source.view({
  input: type({}), output: Source.schema.select.array(), database,
  authorize: ({ principal }) => Boolean(principal.id),
}, async function listSources(_input, context) {
  return context.database(database).select().from(Source);
});

// The durable action: the request row records who asked; its committed create starts the workflow.
const Refresher = application.serviceIdentity('neutral-operator-refresher');
export const RefreshSource = application.workflow('neutral.operator.refresh.v1', {
  input: type({ id: 'string' }), output: type({ id: 'string' }),
}, { identity: Refresher, authority: [RefreshRequest.update.all()], worker: { group: 'neutral-operator', replicas: 1, taskSlots: 1 } },
async input => {
  await RefreshRequest.edit(input.id, target => target.update({ status: 'done' }));
  return { id: input.id };
});
RefreshRequest.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function startRefresh(created) {
  await RefreshSource.start({ id: created.value.id }, { idempotencyKey: `refresh:${created.value.id}` });
});

export const RequestRefresh = RefreshRequest.create.requireApproval({ message: 'Refreshes one source.', expiresIn: '15m' });
export const RetireSource = Source.update.requireApproval({ message: 'Retires one source.', expiresIn: '15m' });

export const operatorSurface = defineOperatorMcpSurface(application, {
  reads: [ListSources],
  commands: [RequestRefresh, RetireSource],
  readOnlyServer: { resource: 'https://operator.example.test/__archimancy/mcp/admin-read' },
  approvalGatedServer: { resource: 'https://operator.example.test/__archimancy/mcp/admin-mutate' },
  deployment: { namespace: 'neutral-operator-system', cursorSecret: { name: 'neutral-operator-cursors', key: 'key' } },
});

export const composition = application.composition;
