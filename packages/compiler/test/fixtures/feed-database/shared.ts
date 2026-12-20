// Shared composition of the feed-database fixtures: two named TransactionalDatabases, `primary` as the
// application default, one model table on each, and a neutral source adapter. Each fixture entrypoint declares
// the feed whose database resolution it exercises.
import { ApplicationHost, app, Database, EventLog, IdentityProvider, Scheduler, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('feed-database', { namespace: 'feed-database-system' });
const Primary = TransactionalDatabase.named('primary');
const Secondary = TransactionalDatabase.named('secondary');
const primaryPostgres = Database.postgres.local({ context: 'feed-database-primary' });
const secondaryPostgres = Database.postgres.local({ context: 'feed-database-secondary' });
const primary = application.provide(Primary, primaryPostgres);
const secondary = application.provide(Secondary, secondaryPostgres);
application.defaults({ database: primary });
application.profile('local', (profile) => {
  profile.provide(Primary, primaryPostgres);
  profile.provide(Secondary, secondaryPostgres);
  profile.provide(Scheduler, Scheduler.local());
  profile.provide(EventLog, EventLog.jetStream({ name: 'feed-database-events', namespace: 'feed-database-system', storageSize: '1Gi' }));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'feed-database-host', namespace: 'feed-database-system' }));
});
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));

const entries = pgTable('feed_database_entries', { id: text('id').primaryKey(), value: integer('value').notNull() });
const archive = pgTable('feed_database_archive', { id: text('id').primaryKey(), value: integer('value').notNull() });
export const primaryDatabase = application.database.bind('primary-records', { provider: primary, schema: { entries } });
export const secondaryDatabase = application.database.bind('secondary-records', { provider: secondary, schema: { archive } });
export const Entry = application.model(entries, { name: 'Entry', database: primaryDatabase });
export const Archived = application.model(archive, { name: 'Archived', database: secondaryDatabase });

export const SourceEventSchema = type({ eventId: 'string', entryId: 'string', value: 'number' });
export const source = {
  item: SourceEventSchema,
  key: (event: typeof SourceEventSchema.infer) => event.eventId,
  poll: { every: '30s', fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
};
