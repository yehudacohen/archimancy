// A neutral consumer of one external change feed. The source is a small HTTP
// service (scripts/feed-check.mjs runs a fake one) with a cursor-paged event
// log, a snapshot for resynchronization, and webhook pushes. The framework owns
// the cursor, generations and handled identities; this application supplies
// only the source adapter and the handler that keeps `feed_entries` current.
import {
  ApplicationHost,
  app,
  Database,
  EventLog,
  feed,
  IdentityProvider,
  Scheduler,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { type } from 'arktype';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';
import { applyEntryEvent, dropOlderGenerations } from './entry-store.js';

const application = app('feed-inbox', { namespace: 'feed-inbox-system' });

// The example's operator is admitted by a fixed header; a real application selects its identity provider.
// Each callback is captured on its own, so each one carries its evidence.
const identity = IdentityProvider.fromEvidence(async (request: Request) => request.headers.get('x-example-operator') !== 'operator' ? undefined : {
  kind: 'provider-identity-evidence' as const,
  principal: { id: 'example-operator', kind: 'human' as const, authenticationMethod: 'example-header', audience: ['feed-inbox'],
    identity: { id: 'example:operator', kind: 'human' as const, issuer: 'feed-inbox-example', subject: 'operator' } },
  trustedContext: { example: true },
}, {
  authenticateOptional: async (request: Request) => request.headers.get('x-example-operator') !== 'operator' ? { state: 'absent' as const } : {
    state: 'authenticated' as const,
    admission: { kind: 'provider-identity-evidence' as const,
      principal: { id: 'example-operator', kind: 'human' as const, authenticationMethod: 'example-header', audience: ['feed-inbox'],
        identity: { id: 'example:operator', kind: 'human' as const, issuer: 'feed-inbox-example', subject: 'operator' } },
      trustedContext: { example: true } },
  },
  handle: async () => new Response(null, { status: 404 }),
  ready: async () => undefined,
});
const postgres = Database.postgres.local({
  context: 'orbstack',
  image: 'docker.io/library/postgres@sha256:526f86d93c6ea08fd3f1fe5605650cacc781b2c6013169a0ad8f42c7d3d84f32',
  physical: { port: 26921, containerName: 'archimancy-feed-inbox-postgres', volumeName: 'archimancy-feed-inbox-data' },
});
const provider = application.provide(TransactionalDatabase, postgres);
application.provide(IdentityProvider, identity);
// The feed's poll schedule runs on the selected Scheduler.
const scheduler = Scheduler.local();
application.provide(Scheduler, scheduler);
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase, postgres);
  profile.provide(IdentityProvider, identity);
  profile.provide(Scheduler, scheduler);
  profile.provide(EventLog, EventLog.jetStream({ name: 'feed-inbox-events', namespace: 'feed-inbox-system', storageSize: '1Gi' }));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'feed-inbox-host' }));
});

const entries = pgTable('feed_entries', {
  id: text('id').primaryKey(),
  value: integer('value').notNull(),
  generation: integer('generation').notNull(),
});
const database = application.database.bind('inbox', {
  provider,
  schema: { entries },
  migrations: { path: '../migrations' },
});
const Entry = application.model(entries, { name: 'Entry', database });

/** The fake source of scripts/feed-check.mjs; a real application would name its provider's endpoint. */
const source = 'http://127.0.0.1:26923';

/** The models the feed's handler reaches, handed to the storage helpers as one record. */
const inboxModels = { entries: { Entry } };

interface SourceEvent { readonly eventId: string; readonly entryId: string; readonly value: number }
const SourceEventSchema = type({ eventId: 'string', entryId: 'string', value: 'number' });

export const Entries = feed('example.entries.v1', {
  item: SourceEventSchema,
  key: event => event.eventId,
  poll: {
    every: '15s',
    async fetch({ cursor, signal }) {
      const response = await fetch(`${source}/events?cursor=${encodeURIComponent(cursor ?? '')}`, { signal });
      if (response.status === 410) return { reset: { reason: 'cursor_expired' } };
      if (!response.ok) throw new Error(`Source events failed with HTTP ${response.status}.`);
      // typecast: the example's fake source serves this events page shape; the feed validates each item.
      return await response.json() as { items: SourceEvent[]; cursor: string; more: boolean };
    },
  },
  resync: {
    async page({ cursor, signal }) {
      const response = await fetch(`${source}/snapshot?cursor=${encodeURIComponent(cursor ?? '')}`, { signal });
      if (!response.ok) throw new Error(`Source snapshot failed with HTTP ${response.status}.`);
      // typecast: the example's fake source serves this snapshot page shape; the feed validates each item.
      return await response.json() as { items: SourceEvent[]; cursor: string; done: boolean };
    },
    // After a resync, drop the entries the snapshot no longer carries: every row of an older generation, found by
    // paging through the table in the same transaction as the last snapshot page.
    complete: ({ generation }) => dropOlderGenerations(inboxModels, generation),
  },
  handle: (event, context) => applyEntryEvent(inboxModels, event, context.feed.generation),
});

const FeedState = type({ id: 'string', generation: 'number', phase: 'string', 'cursor?': 'string', 'resyncCursor?': 'string', 'updatedAt?': 'string' });
const PollResult = type({
  generation: 'number', phase: 'string', 'cursor?': 'string', pages: 'number', handled: 'number', duplicates: 'number',
  'reset?': { reason: 'string', generation: 'number' },
});

export const AllEntries = Entry.view({
  input: type({}),
  output: Entry.schema.select.array(),
  database,
  authorize: () => true,
  budgets: { maxRows: 50 },
}, function allEntries(_input, context) {
  return context.select(Entry).orderBy((entry) => entry.id.asc());
});
AllEntries.public({ anonymous: true });

const http = application.http('inbox', { namespace: 'feed-inbox-system' });
export const listEntries = http.get('list-entries', '/feed/entries', AllEntries);

export const pollEntries = http.post('poll-entries', '/feed/poll', { input: type({}), output: PollResult, authorize: () => true },
  async () => Entries.poll());
export const resyncEntries = http.post('resync-entries', '/feed/resync', { input: type({}), output: PollResult, authorize: () => true },
  async () => Entries.resync());
export const entriesState = http.post('entries-state', '/feed/state', { input: type({}), output: FeedState, authorize: () => true },
  async () => Entries.state());

/** Source pushes: the fake source signs nothing, so this neutral example accepts a shared header value. */
export const receiveSourceEvents = http.webhook('source-events', '/webhooks/source', {
  event: type({ id: 'string', items: SourceEventSchema.array() }),
  output: type({ generation: 'number', handled: 'number', duplicates: 'number' }),
  authenticate: async (request) => {
    if (request.headers['x-example-source'] !== 'fake-source') throw new Error('Unrecognized webhook source.');
    // typecast: the fake source's webhook body; the declared event schema validates it after authentication.
    return JSON.parse(new TextDecoder().decode(request.body)) as { id: string; items: SourceEvent[] };
  },
}, async (request) => Entries.deliver(request.input.items));

export const composition = application.composition;
