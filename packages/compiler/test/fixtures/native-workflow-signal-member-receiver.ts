import { app, Database, TransactionalDatabase, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('neutral-native-signal-member-receiver', { namespace: 'neutral-signal-system' });
const database = Database.postgres.local({ context: 'neutral-fixture-daemon' });
const engine = WorkflowEngine.hatchet({ name: 'neutral-signal-engine', namespace: 'neutral-signal-system', provision: true, mode: 'stack' });
const binding = application.provide(TransactionalDatabase, database);
const records = pgTable('native_query_records', { id: text('id').primaryKey() });
application.database.bind('signals', { provider: binding, schema: { records }, migrations: { path: './query-reader-migrations' } });
application.provide(WorkflowEngine, engine);
application.profile('local', profile => { profile.provide(TransactionalDatabase, database); profile.provide(WorkflowEngine, engine); });
const Approval = application.workflow.signal('neutral.approval.v1', { input: type({ id: 'string' }), actions: { approve: type({ accepted: 'boolean' }) } });
application.role('neutral-reviewer').can(Approval.read, Approval.approve);
const grantAccessTo = { id: 'neutral-reviewer', kind: 'human', issuer: 'neutral-fixture', subject: 'reviewer' } as const;
// The registrar reached through the application member chain, with no alias.
application.workflow('neutral.member-approval.v1', { input: type({ id: 'string' }), output: type({ id: 'string' }) },
  { worker: { group: 'neutral-member-worker' } }, async input => {
    await application.workflow.emitSignal(Approval, { input, expiresIn: '1h', target: input, grantAccessTo });
    return { id: input.id };
  });
// The registrar under an arbitrary local name.
const flows = application.workflow;
flows('neutral.alias-approval.v1', { input: type({ id: 'string' }), output: type({ id: 'string' }) },
  { worker: { group: 'neutral-alias-worker' } }, async input => {
    await flows.emitSignal(Approval, { input, expiresIn: '1h', target: input, grantAccessTo });
    return { id: input.id };
  });
export const composition = application.composition;
