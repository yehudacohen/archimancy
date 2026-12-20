// Neutral fixture base: one application with three models in one database and a workflow engine.
import { app, Database, EventLog, IdentityProvider, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-nested-captures', { namespace: 'neutral-nested-captures' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'e'.repeat(64)}`,
  physical: { port: 25445, containerName: 'neutral-nested-captures-db', volumeName: 'neutral-nested-captures-data' } });
const provider = application.provide(TransactionalDatabase, primary);
const engine = WorkflowEngine.hatchet({ name: 'neutral-nested-captures-engine', namespace: 'neutral-nested-captures', mode: 'stack' });
application.provide(WorkflowEngine, engine);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, WorkflowGateway.local());
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-nested-captures-events', namespace: 'neutral-nested-captures', storageSize: '1Gi' }));
});
const entries = pgTable('nested_capture_entries', { id: text('id').primaryKey(), value: integer('value').notNull() });
const tallies = pgTable('nested_capture_tallies', { id: text('id').primaryKey(), count: integer('count').notNull() });
const audits = pgTable('nested_capture_audits', { id: text('id').primaryKey(), note: text('note').notNull() });
const database = application.database.bind('captures', { provider, schema: { entries, tallies, audits } });
export const Entry = application.model(entries, { name: 'Entry', database });
export const Tally = application.model(tallies, { name: 'Tally', database });
export const Audit = application.model(audits, { name: 'Audit', database });
// A module facade: a model beside a plain method, as an included module's instance is.
export const ledger = { Audit, describe: (value: number) => `ledger ${value}` };
