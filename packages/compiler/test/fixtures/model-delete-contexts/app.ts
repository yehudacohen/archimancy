// Neutral fixture: Model.delete and Model.deleteMany from every context that binds model handles: a feed page
// (directly and through a record passed to a helper), an HTTP route and a stream processor (through the record), and
// an agent tool (directly). The delete policy refuses locked rows, so each path must run the model's delete command.
import { AI } from '@archimancy/ai';
import { app, Database, EventLog, feed, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { removeThrough } from './store.js';

export const application = app('neutral-model-delete-contexts', { namespace: 'neutral-delete-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'e'.repeat(64)}`,
  physical: { port: 25446, containerName: 'neutral-model-delete-contexts-db', volumeName: 'neutral-model-delete-contexts-data' } });
const provider = application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.fromEvidence(async (request: Request) =>
  request.headers.get('x-neutral-operator') !== 'operator' ? undefined : { kind: 'provider-identity-evidence' as const,
    principal: { id: 'neutral-operator', kind: 'human' as const, authenticationMethod: 'neutral-header', audience: ['neutral-model-delete-contexts'],
      identity: { id: 'neutral:operator', kind: 'human' as const, issuer: 'neutral-delete', subject: 'operator' } },
    trustedContext: {} }));
application.provide(AI, AI.deterministic({ fixture: { response: 'removed' } }));
const events = EventLog.jetStream({ name: 'neutral-model-delete-contexts-events', namespace: 'neutral-delete-system', storageSize: '1Gi' });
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
const models = { Item };

// HTTP route through the record.
export const Remove = application.http('api').post('remove', '/remove', {
  input: type({ ids: 'string[]' }), output: type({ deleted: 'number' }), authorize: () => true,
}, async request => removeThrough(models, request.input.ids));

Item.on.delete({ processor: { replicas: 1, concurrency: 1 } }, async function onDeleteItemRemoved() {});
// Stream processor through the record.
Request.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function removeRequested(created) {
  await removeThrough(models, created.value.ids.split(','));
});

// Feed page: directly, or through the record.
export const Removals = feed('neutral.delete.removals.v1', {
  item: type({ id: 'string', ids: 'string[]', via: "'direct' | 'record'" }),
  key: item => item.id,
  poll: { fetch: async () => ({ items: [
    { id: 'r1', ids: ['a'], via: 'direct' as const }, { id: 'r2', ids: ['b', 'c'], via: 'direct' as const },
    { id: 'r3', ids: ['d', 'e', 'f'], via: 'record' as const }] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  handle: async item => {
    const [only, ...rest] = item.ids;
    if (item.via === 'record') await removeThrough(models, item.ids);
    else if (only !== undefined && rest.length === 0) await Item.delete({ identity: only });
    else await Item.deleteMany({ identities: item.ids });
  },
});

// Agent tool: directly.
const RemoveItemsInput = type({ ids: 'string[]' });
const RemoveItemsOutput = type({ deleted: 'number' });
export async function removeItems(input: typeof RemoveItemsInput.infer): Promise<typeof RemoveItemsOutput.infer> {
  await Item.deleteMany({ identities: input.ids });
  return { deleted: input.ids.length };
}
const remover = application.serviceIdentity('remover');
remover.can(removeItems);
export const Remover = application.agent('remover', {
  identity: remover,
  model: AI.model('deterministic', { capabilities: [AI.chat, AI.tools] }),
  instructions: 'Remove the admitted items.',
  tools: [removeItems],
}, async (request, context) => ({ threadId: request.threadId, runId: context.runId }));

export const composition = application.composition;
