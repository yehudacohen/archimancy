// Neutral fixture base: an application with a feed and a model. `refused-job.ts` and `refused-reaction.ts` capture
// the feed where no worker can reach a feed worker, so each capture must refuse at compile time.
import { app, Database, EventLog, feed, IdentityProvider, JobRuntime, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-feed-refused', { namespace: 'neutral-feed-refused-system' });
const primary = Database.postgres.local({ context: 'neutral-feed-refused' });
const provider = application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.provide(JobRuntime, JobRuntime.local({ persistence: 'application-database' }));
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-feed-refused-events', namespace: 'neutral-feed-refused-system', storageSize: '1Gi' }));
});

export const Entries = feed('neutral.refused-entries.v1', {
  item: type({ id: 'string' }),
  key: entry => entry.id,
  poll: { fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  async handle() {},
});

const records = pgTable('neutral_refused_records', { id: text('id').primaryKey(), value: integer('value').notNull() });
const database = application.database.bind('records', { provider, schema: { records } });
export const Record = application.model(records, { name: 'Record', database });

export async function deliverRecord(id: string) { return Entries.deliver([{ id }]); }
