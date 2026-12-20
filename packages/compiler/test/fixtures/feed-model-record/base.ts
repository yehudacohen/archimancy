// Neutral fixture base: one application with two models in one database, shared by the record-capture entrypoints.
import { app, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-feed-model-record', { namespace: 'neutral-feed-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'d'.repeat(64)}`,
  physical: { port: 25444, containerName: 'neutral-feed-model-record-db', volumeName: 'neutral-feed-model-record-data' } });
const provider = application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-feed-model-record-events', namespace: 'neutral-feed-system', storageSize: '1Gi' }));
});
const entries = pgTable('record_entries', { id: text('id').primaryKey(), value: integer('value').notNull() });
const tallies = pgTable('record_tallies', { id: text('id').primaryKey(), count: integer('count').notNull() });
const database = application.database.bind('records', { provider, schema: { entries, tallies } });
export const Entry = application.model(entries, { name: 'Entry', database });
export const Tally = application.model(tallies, { name: 'Tally', database });
