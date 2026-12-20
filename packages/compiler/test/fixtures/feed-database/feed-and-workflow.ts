// A polled feed beside an exported workflow on an application whose default database aliases a named binding:
// the workflow's start schedule and the feed's poll schedule share one canonical state authority.
import { ApplicationHost, app, Database, EventLog, feed, IdentityProvider, Scheduler, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from 'arktype';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';

const application = app('feed-and-workflow', { namespace: 'feed-and-workflow-system' });
const Primary = TransactionalDatabase.named('primary');
const postgres = Database.postgres.local({ context: 'feed-and-workflow-primary' });
const primary = application.provide(Primary, postgres);
application.defaults({ database: primary });
const engine = WorkflowEngine.hatchet({ name: 'feed-and-workflow-hatchet', namespace: 'feed-and-workflow-system', provision: true, mode: 'stack',
  worker: { replicas: 1, taskSlots: 1, durableSlots: 1, healthPort: 8081, gracefulShutdownSeconds: 10, scaling: { mode: 'fixed' } } });
application.provide(WorkflowEngine, engine);
application.profile('local', (profile) => {
  profile.provide(Primary, postgres);
  profile.provide(Scheduler, Scheduler.local());
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, WorkflowGateway.local());
  profile.provide(EventLog, EventLog.jetStream({ name: 'feed-and-workflow-events', namespace: 'feed-and-workflow-system', storageSize: '1Gi' }));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'feed-and-workflow-host', namespace: 'feed-and-workflow-system' }));
});
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));

const entries = pgTable('feed_and_workflow_entries', { id: text('id').primaryKey(), value: integer('value').notNull() });
const records = application.database.bind('feed-and-workflow-records', { provider: primary, schema: { entries } });
const Entry = application.model(entries, { name: 'Entry', database: records });
// A model with no database option takes the application default, which is recorded as an alias of `primary`.
export const Note = application.model('Note', { spec: type({ id: 'string' }) });

const SourceEventSchema = type({ eventId: 'string', entryId: 'string', value: 'number' });
const source = {
  item: SourceEventSchema,
  key: (event: typeof SourceEventSchema.infer) => event.eventId,
  poll: { every: '30s', fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
};

export const Entries = feed('example.feed-and-workflow.v1', {
  ...source,
  async handle(event) {
    await Entry.edit(event.entryId, async (entry) => { await entry.update({ value: event.value }); });
  },
});
export const Refresh = application.workflow(
  'example.feed-and-workflow.refresh.v1',
  { input: type({ entryId: 'string' }), output: type({ entryId: 'string' }) },
  async input => input,
);
export const composition = application.composition;
