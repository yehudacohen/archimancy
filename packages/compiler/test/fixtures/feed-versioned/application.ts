// Neutral fixture: a feed whose snapshot names the poll position it is consistent from, with entity and version.
import { app, Database, feed, IdentityProvider, Scheduler, TransactionalDatabase, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { changeEntity, changeVersion } from './identity';

const application = app('neutral-feed-versioned', { namespace: 'neutral-feed-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'d'.repeat(64)}`,
  physical: { port: 25446, containerName: 'neutral-feed-versioned-db', volumeName: 'neutral-feed-versioned-data' } });
application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
const engine = WorkflowEngine.hatchet({ name: 'neutral-versioned-engine', namespace: 'neutral-feed-system', provision: true, mode: 'stack' });
application.provide(WorkflowEngine, engine);
application.provide(Scheduler, Scheduler.hatchet());
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary); profile.provide(WorkflowEngine, engine); profile.provide(Scheduler, Scheduler.hatchet());
});
export const Changes = feed('neutral.versioned-changes.v1', {
  item: type({ id: 'string', version: 'number' }),
  key: change => `${change.id}@${change.version}`,
  // Each calls an imported helper, so the worker must bind the callbacks' imports as it does the key's.
  entity: change => changeEntity(change),
  version: change => changeVersion(change),
  poll: { every: '1m', fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true, since: '0' }) },
  async handle() {},
});
export const composition = application.composition;
