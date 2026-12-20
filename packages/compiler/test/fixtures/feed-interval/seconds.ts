// Neutral fixture: a feed polled every 30 s on a Scheduler whose selected provider uses five-field cron.
import { app, Database, feed, IdentityProvider, Scheduler, TransactionalDatabase, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('neutral-feed-interval', { namespace: 'neutral-feed-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'d'.repeat(64)}`,
  physical: { port: 25444, containerName: 'neutral-feed-interval-db', volumeName: 'neutral-feed-interval-data' } });
application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
const engine = WorkflowEngine.hatchet({ name: 'neutral-interval-engine', namespace: 'neutral-feed-system', provision: true, mode: 'stack' });
application.provide(WorkflowEngine, engine);
application.provide(Scheduler, Scheduler.hatchet());
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary); profile.provide(WorkflowEngine, engine); profile.provide(Scheduler, Scheduler.hatchet());
});
export const Entries = feed('neutral.interval-entries.v1', {
  item: type({ id: 'string' }),
  key: entry => entry.id,
  poll: { every: '30s', fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  async handle() {},
});
export const composition = application.composition;
