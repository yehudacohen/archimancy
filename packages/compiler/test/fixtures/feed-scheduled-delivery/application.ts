// Neutral fixture: a schedule whose handler delivers items into a feed through the captured feed handle, and a
// second schedule that reaches the feed through a module helper. The feed has no poll cadence of its own, so no
// framework poll schedule supplies the feed worker's endpoint.
import { ApplicationHost, app, Database, EventLog, feed, IdentityProvider, Scheduler, schedule, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';

const application = app('neutral-feed-scheduled', { namespace: 'neutral-feed-scheduled-system' });
const primary = Database.postgres.local({ context: 'neutral-feed-scheduled' });
application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(Scheduler, Scheduler.local());
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-feed-scheduled-events', namespace: 'neutral-feed-scheduled-system', storageSize: '1Gi' }));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'neutral-feed-scheduled-host', namespace: 'neutral-feed-scheduled-system' }));
});

export const Entries = feed('neutral.scheduled-entries.v1', {
  item: type({ eventId: 'string', entryId: 'string', value: 'number' }),
  key: event => event.eventId,
  poll: { fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  async handle() {},
});

export const Maintenance = schedule({ id: 'neutral.entries-maintenance.v1', every: '1m', overlap: 'skip' }, async (context) => {
  await Entries.deliver([{ eventId: `maintenance:${context.scheduledAt}`, entryId: 'maintenance', value: 0 }]);
});

async function sweep() { return Entries.resync(); }
export const Sweep = schedule({ id: 'neutral.entries-sweep.v1', every: '5m', overlap: 'skip' }, async () => {
  await sweep();
});

export const composition = application.composition;
