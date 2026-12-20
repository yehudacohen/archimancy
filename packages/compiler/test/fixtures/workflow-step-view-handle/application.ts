// Neutral fixture: a durable workflow step reads a view through the view's public handle, taking a snapshot. The
// view is exposed by one internal gateway, which is how a workflow step reaches it.
import { app, IdentityProvider, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('neutral-step-view', { namespace: 'neutral-step-view' });
application.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'neutral-step-view' }));
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter', application: 'neutral-step-view', subject: 'test', audience: ['neutral-step-view'],
  catalogRevision: 'test', authorityRevision: 'test',
}));

const entries = pgTable('neutral_entries', { id: text('id').primaryKey() });
const database = application.database.postgres('entries', { schema: { entries } });
const Entry = application.model(entries, { name: 'Entry', database });

export const PendingEntries = Entry.view({
  input: type({ limit: '1 <= number.integer <= 100', '+': 'reject' }),
  output: type({ ids: 'string[]' }),
  database,
  authorize: ({ principal }) => principal?.kind === 'service' || principal?.kind === 'execution',
  budgets: { timeoutMs: 1_000, maxRows: 100, maxResultBytes: 16_384 },
}, async function pendingEntries() {
  return { ids: [] };
});

application.gateway('entry-reads', {
  visibility: 'internal',
  queries: [PendingEntries],
  commands: [],
  deployment: { namespace: 'neutral-step-view', cursorSecret: { name: 'entry-reads-cursor', key: 'key' } },
});

const Reader = application.serviceIdentity('entry-reader');

export const CountPending = application.workflow(
  'neutral.count-pending.v1',
  { input: type({ limit: 'number.integer' }), output: type({ pending: 'number.integer' }) },
  { identity: Reader },
  async function countPending(input) {
    const snapshot = await PendingEntries({ limit: input.limit }).snapshot();
    return { pending: snapshot.value.ids.length };
  },
);

export const composition = application.composition;
