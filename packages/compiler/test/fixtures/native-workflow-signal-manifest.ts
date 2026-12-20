import { app, Database, TransactionalDatabase, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('neutral-native-signal-manifest', { namespace: 'neutral-signal-system' });
const database = Database.postgres.local({ context: 'neutral-fixture-daemon' });
const engine = WorkflowEngine.hatchet({ name: 'neutral-signal-engine', namespace: 'neutral-signal-system', provision: true, mode: 'stack' });
const binding = application.provide(TransactionalDatabase, database);
const records = pgTable('native_query_records', { id: text('id').primaryKey() });
application.database.bind('signals', { provider: binding, schema: { records }, migrations: { path: './query-reader-migrations' } });
application.provide(WorkflowEngine, engine);
application.profile('local', profile => { profile.provide(TransactionalDatabase, database); profile.provide(WorkflowEngine, engine); });
const workflow = application.workflow;
const Approval = workflow.signal('neutral.approval.v1', { input: type({ id: 'string' }), actions: { approve: type({ accepted: 'boolean' }) } });
workflow('neutral.issue-approval.v1', { input: type({ id: 'string' }), output: type({ id: 'string' }) },
  { worker: { group: 'neutral-signal-worker' } }, async input => {
    await workflow.emitSignal(Approval, { input, expiresIn: '1h', target: input, grantAccessTo: {
      id: 'neutral-reviewer', kind: 'human', issuer: 'neutral-fixture', subject: 'reviewer',
    } });
    return { id: input.id };
  });
export const composition = application.composition;
