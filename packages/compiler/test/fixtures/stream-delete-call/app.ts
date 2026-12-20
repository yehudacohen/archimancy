// Neutral fixture: a stream processor, an HTTP route, a feed page and an agent tool, each of whose callbacks reaches a model as a whole (Item.get) and also calls Item.delete directly
// (the same callback shapes in every context that binds model handles).
import { AI } from '@archimancy/ai';
import { app, Database, EventLog, feed, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-stream-delete-call', { namespace: 'neutral-stream-delete-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'e'.repeat(64)}`,
  physical: { port: 25447, containerName: 'neutral-stream-delete-call-db', volumeName: 'neutral-stream-delete-call-data' } });
const provider = application.provide(TransactionalDatabase, primary);
application.provide(AI, AI.deterministic({ fixture: { response: 'removed' } }));
application.provide(IdentityProvider, IdentityProvider.fromEvidence(async (request: Request) =>
  request.headers.get('x-neutral-operator') !== 'operator' ? undefined : { kind: 'provider-identity-evidence' as const,
    principal: { id: 'neutral-operator', kind: 'human' as const, authenticationMethod: 'neutral-header', audience: ['neutral-stream-delete-call'],
      identity: { id: 'neutral:operator', kind: 'human' as const, issuer: 'neutral-delete', subject: 'operator' } },
    trustedContext: {} }));
const events = EventLog.jetStream({ name: 'neutral-stream-delete-call-events', namespace: 'neutral-stream-delete-system', storageSize: '1Gi' });
application.provide(EventLog, events);
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(EventLog, events);
});
const items = pgTable('delete_items', { id: text('id').primaryKey(), state: text('state').notNull() });
const requests = pgTable('delete_requests', { id: text('id').primaryKey(), ids: text('ids').notNull() });
const database = application.database.bind('deletes', { provider, schema: { items, requests } });
const Item = application.model(items, { name: 'DeleteItem', database });
const Request = application.model(requests, { name: 'DeleteRequest', database });
Item.delete.beforeCommit({}, async function refuseLocked(item) {
  if (item.value.state === 'locked') throw new Error('neutral-delete-locked-row');
});

// Stream processor: a callback that reaches the model as a whole (Item.get) and also calls Item.delete directly.
async function removeOne(id: string) {
  const item = await Item.get(id);
  if (item) await Item.delete({ identity: id });
}
Request.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function removeRequested(created) {
  await removeOne(created.value.ids);
});
// HTTP route, feed page and agent tool: the same whole-model capture plus a direct delete call.
export const Remove = application.http('api').post('remove', '/remove', {
  input: type({ id: 'string' }), output: type({ deleted: 'number' }), authorize: () => true,
}, async request => { await removeOne(request.input.id); return { deleted: 1 }; });
export const Removals = feed('neutral.stream-delete.removals.v1', {
  item: type({ id: 'string' }), key: item => item.id,
  poll: { fetch: async () => ({ items: [] }) }, resync: { page: async () => ({ items: [], done: true }) },
  handle: async item => { await removeOne(item.id); },
});
const RemoveItemInput = type({ id: 'string' });
const RemoveItemOutput = type({ deleted: 'number' });
export async function removeItem(input: typeof RemoveItemInput.infer): Promise<typeof RemoveItemOutput.infer> {
  await removeOne(input.id);
  return { deleted: 1 };
}
const remover = application.serviceIdentity('remover');
remover.can(removeItem);
export const Remover = application.agent('remover', {
  identity: remover,
  model: AI.model('deterministic', { capabilities: [AI.chat, AI.tools] }),
  instructions: 'Remove the admitted items.',
  tools: [removeItem],
}, async (request, context) => ({ threadId: request.threadId, runId: context.runId }));
export const composition = application.composition;
