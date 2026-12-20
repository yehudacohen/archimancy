import { ActorRuntime, app, EventLog, IdentityProvider, ObjectStorage, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { readApplicationEksProductBindings } from '@archimancy/deployment-contract';
import { AgenticPlatform } from '@archimancy/start-agentic';
import { pgTable, text } from 'drizzle-orm/pg-core';

const bindings = readApplicationEksProductBindings(process.env.ARCHIMANCY_PLATFORM_BINDINGS);
if (!bindings) throw new Error('The fixture requires shared product bindings.');
const { namespace } = bindings;
const application = app('guestbook', { namespace });
const postgres = AgenticPlatform.database(bindings, 'primary');
const provider = application.provide(TransactionalDatabase, postgres);
const identity = IdentityProvider.from(async () => undefined, {
  authenticateOptional: async request => request.headers.has('authorization') ? { state: 'rejected' } : { state: 'absent' },
});
application.provide(IdentityProvider, identity);
const published = pgTable('published_entries', { id: text('id').primaryKey() });
const drafts = pgTable('private_drafts', { id: text('id').primaryKey() });
const database = application.database.bind('application', {
  provider, schema: { published, drafts }, migrations: { path: './0000_entries.sql' },
});
const Entry = application.model(published, { name: 'PublishedEntry', database });
const Draft = application.model(drafts, { name: 'PrivateDraft', database });
const publishedEntries = application.query('guestbook.published.v1', {
  input: type({}), output: Entry.schema.select.array(), database, reads: [Entry],
  authorize: () => true, run: async ({ context }) => context.database(database).select().from(Entry),
}).public({ anonymous: true });
const ownDrafts = application.query('guestbook.drafts.v1', {
  input: type({}), output: Draft.schema.select.array(), database, reads: [Draft],
  authorize: ({ principal }) => principal.identity?.subject === 'neutral-user',
  run: async ({ context }) => context.database(database).select().from(Draft),
}).public();
application.gateway('public', {
  visibility: 'public', queries: [publishedEntries, ownDrafts],
  deployment: { namespace, cursorSecret: { name: 'guestbook-query-cursor', key: 'key' } },
});
const actorState = ObjectStorage.s3({
  name: 'actor-state', bucket: 'guestbook-state', region: 'us-east-1', endpoint: 'https://objects.example.test',
  credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'guestbook-actor-state', namespace },
  ownership: 'external',
});
application.provide(ObjectStorage, actorState);
application.profile('aws-platform', profile => {
  profile.provide(TransactionalDatabase, postgres);
  profile.provide(IdentityProvider, identity);
  profile.provide(EventLog, EventLog.jetStream({ name: 'events', provision: false, namespace }));
  profile.provide(ActorRuntime, ActorRuntime.celld({ stateStore: actorState, replicas: 1 }));
  profile.defaults({ layout: { http: [{
    name: 'public-reads', reason: 'authority', note: 'Only published entries are readable without a principal.',
    members: [{ gateway: 'public', queries: 'anonymous' }],
  }] } });
});

export const composition = application.composition;
