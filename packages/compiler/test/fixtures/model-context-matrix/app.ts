// Neutral fixture: each function-native context reaches two models through a captured record passed to a helper
// (store.ts), which calls every public model operation, findPage across more than one page included.
import { app, Database, EventLog, feed, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';
import { editRepeatedly, insertTwice, touch, touchInEdit } from './store.js';

export const application = app('neutral-model-context-matrix', { namespace: 'neutral-matrix-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'e'.repeat(64)}`,
  physical: { port: 25445, containerName: 'neutral-model-context-matrix-db', volumeName: 'neutral-model-context-matrix-data' } });
const provider = application.provide(TransactionalDatabase, primary);
// The identity callback is captured on its own, so it carries its evidence inline.
application.provide(IdentityProvider, IdentityProvider.fromEvidence(async (request: Request) =>
  request.headers.get('x-neutral-operator') !== 'operator' ? undefined : { kind: 'provider-identity-evidence' as const,
    principal: { id: 'neutral-operator', kind: 'human' as const, authenticationMethod: 'neutral-header', audience: ['neutral-model-context-matrix'],
      identity: { id: 'neutral:operator', kind: 'human' as const, issuer: 'neutral-matrix', subject: 'operator' } },
    trustedContext: {} }));
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-model-context-matrix-events', namespace: 'neutral-matrix-system', storageSize: '1Gi' }));
});
const items = pgTable('matrix_items', { id: text('id').primaryKey(), group: text('group').notNull(), value: integer('value').notNull() });
const tallies = pgTable('matrix_tallies', { id: text('id').primaryKey(), count: integer('count').notNull() });
const database = application.database.bind('matrix', { provider, schema: { items, tallies } });
const Item = application.model(items, { name: 'MatrixItem', database });
const Tally = application.model(tallies, { name: 'MatrixTally', database });

const models = { Item, tallies: { Tally } };
const TouchInput = type({ id: 'string', group: 'string', 'remove?': 'string' });
const TouchOutput = type({ paged: 'number', pages: 'number', found: 'number', tally: 'number' });

// HTTP route.
const api = application.http('api');
export const Touch = api.post('touch', '/touch', { input: TouchInput, output: TouchOutput, authorize: () => true },
  async request => touch(models, request.input));

// HTTP route whose insert and paging run inside one Model.edit transaction.
export const TouchInEdit = api.post('touch-in-edit', '/touch-in-edit', {
  input: type({ id: 'string', group: 'string', 'fail?': 'boolean' }), output: TouchOutput, authorize: () => true },
async request => touchInEdit(models, request.input));

// HTTP routes that write the same row more than once in one invocation.
const Value = type({ value: 'number' });
export const EditRepeatedly = api.post('edit-repeatedly', '/edit-repeatedly', {
  input: type({ id: 'string', steps: 'number[]' }), output: Value, authorize: () => true },
async request => editRepeatedly(models, request.input));
export const InsertTwice = api.post('insert-twice', '/insert-twice', {
  input: type({ id: 'string', group: 'string' }), output: Value, authorize: () => true },
async request => insertTwice(models, request.input));

// Feed handle: each item is one touch, in the page's transaction.
export const Touches = feed('neutral.matrix.touches.v1', {
  item: type({ id: 'string', group: 'string' }),
  key: item => item.id,
  poll: { fetch: async () => ({ items: [{ id: 'feed-1', group: 'feed' }, { id: 'feed-2', group: 'feed' }, { id: 'feed-3', group: 'feed' }] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  handle: async item => { await touch(models, item); },
});
export const composition = application.composition;
