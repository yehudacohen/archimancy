// Neutral fixture: a workflow and a model lifecycle processor each run Entry.create themselves; the create's beforeCommit policy reads a Guard row
// through its transaction models. The workflow's database role must reach the Guard table.
import { app, Database, EventLog, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-command-policy-participants');
const native = Database.postgres.local({ context: 'inert-daemon' });
const provider = application.provide(TransactionalDatabase, native);
const engine = WorkflowEngine.hatchet({ name: 'neutral-policy-engine', namespace: 'default', mode: 'stack' });
application.provide(WorkflowEngine, engine);
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, native);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, WorkflowGateway.local());
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-policy-events', namespace: 'default', storageSize: '1Gi' }));
});
const entries = pgTable('policy_entries', { id: text('id').primaryKey(), guardId: text('guard_id').notNull() });
const guards = pgTable('policy_guards', { id: text('id').primaryKey() });
const database = application.database.bind('policy', { provider, schema: { entries, guards } });
const Entry = application.model(entries, { name: 'PolicyEntry', database });
const Guard = application.model(guards, { name: 'PolicyGuard', database });
Entry.create.beforeCommit({ transaction: { models: [Guard] } }, async function guardEntry(_entry, input, context) {
  if (!await context.models.PolicyGuard?.get({ id: input.guardId })) throw new Error('neutral-guard-missing');
});

const Runner = application.serviceIdentity('neutral-policy-runner');
export const RecordEntry = application.workflow('neutral.policy.record.v1', {
  input: type({ id: 'string', guardId: 'string' }), output: type({ id: 'string' }),
}, { identity: Runner, authority: [Entry.create.all()], worker: { group: 'neutral-policy', replicas: 1, taskSlots: 1 } },
async input => { await Entry.create({ id: input.id, guardId: input.guardId }); return { id: input.id }; });
Guard.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function recordGuardEntry(created) {
  await Entry.create({ id: `entry-${created.value.id}`, guardId: created.value.id });
});
export const composition = application.composition;
