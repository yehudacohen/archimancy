// Neutral fixture: one of each generated runtime (an HTTP route, a command processor with a beforeCommit, a stream
// processor, a feed worker and its schedule control) whose callbacks use a handler-safe value imported from the
// authoring entrypoint. No runtime bundle may carry the authoring modules for it.
import { app, ApplicationHost, applicationCausalPrincipalContext, ApplicationRequestError, Database, EventLog, feed, IdentityProvider, Scheduler, TransactionalDatabase, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-runtime-bundle-imports', { namespace: 'neutral-bundle-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'f'.repeat(64)}`,
  physical: { port: 25447, containerName: 'neutral-runtime-bundle-imports-db', volumeName: 'neutral-runtime-bundle-imports-data' } });
const provider = application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
const engine = WorkflowEngine.hatchet({ name: 'neutral-bundle-engine', namespace: 'neutral-bundle-system', provision: true, mode: 'stack' });
application.provide(WorkflowEngine, engine);
application.provide(Scheduler, Scheduler.hatchet());
const events = EventLog.jetStream({ name: 'neutral-bundle-events', namespace: 'neutral-bundle-system', storageSize: '1Gi' });
application.provide(EventLog, events);
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary); profile.provide(WorkflowEngine, engine); profile.provide(Scheduler, Scheduler.hatchet());
  profile.provide(EventLog, events); profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'neutral-bundle-web' }));
});
const notes = pgTable('bundle_notes', { id: text('id').primaryKey(), owner: text('owner').notNull(), body: text('body').notNull() });
const database = application.database.bind('notes', { provider, schema: { notes }, migrations: { path: './migrations' } });
const Note = application.model(notes, { name: 'BundleNote', database });

// Command processor: the create policy reads the causal principal.
Note.create.beforeCommit({}, async function ownNote(note, _input, context) {
  if (context.principal && note.value.owner !== applicationCausalPrincipalContext(context.principal).id) throw new Error('neutral-bundle-not-owner');
});
// Stream processor.
Note.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function noteCreated(created) {
  if (!created.value.body) throw new Error('neutral-bundle-empty');
});
// HTTP route: authorization reads the causal principal; the handler refuses with a typed request error.
export const Write = application.http('api').post('write', '/write', {
  input: type({ id: 'string', body: 'string' }), output: type({ id: 'string' }),
  authorize: (_request, { principal }) => applicationCausalPrincipalContext(principal).id.length > 0,
}, async request => {
  if (!request.input.body) throw new ApplicationRequestError(422, 'neutral_bundle_empty');
  await Note.insert({ id: request.input.id, owner: 'neutral', body: request.input.body });
  return { id: request.input.id };
});
// Feed worker and its poll schedule.
export const Notes = feed('neutral.bundle-notes.v1', {
  item: type({ id: 'string', body: 'string' }),
  key: item => item.id,
  poll: { every: '1m', fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  handle: async item => { await Note.edit(item.id, target => target.update({ body: item.body })); },
});
export const composition = application.composition;
