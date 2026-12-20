// Neutral fixture: a fixed schedule whose handler runs a workflow declared before it, with an explicit idempotency
// key. The generated schedule-control worker starts each run through the private workflow gateway.
import { app, Database, schedule, Scheduler, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('neutral-schedule-workflow');
const database = Database.postgres.local({ context: 'inert-daemon' });
application.provide(TransactionalDatabase, database);
const engine = WorkflowEngine.hatchet({ name: 'neutral-schedule-workflow-engine', namespace: 'default', mode: 'stack' });
const scheduler = Scheduler.local();
application.provide(WorkflowEngine, engine);
application.provide(Scheduler, scheduler);
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase, database);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, WorkflowGateway.local());
  profile.provide(Scheduler, scheduler);
});

export const Summarize = application.workflow('neutral.local-summarize.v1', {
  input: type({ window: 'string' }), output: type({ summarized: 'number' }),
}, { retries: 1 }, async () => ({ summarized: 1 }));

export const Every = schedule({ id: 'neutral.local-summarize-every.v1', every: '1s', overlap: 'skip' }, async (context) =>
  Summarize.run({ window: context.scheduledAt }, { idempotencyKey: `summarize:${context.scheduledAt}` }));

export const composition = application.composition;
