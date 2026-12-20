// Public authoring only: a schedule drives a single-step workflow whose step uses a module-scope helper.
import { app, Database, schedule, Scheduler, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('native-scheduled-step');
const native = Database.postgres.local({ context: 'inert-daemon' });
const databaseProvider = application.provide(TransactionalDatabase, native);
application.model('Item', { spec: type({ id: 'string' }), database: databaseProvider });
const engine = WorkflowEngine.hatchet({ name: 'native-scheduled-step-engine', namespace: 'default', mode: 'stack' });
const gateway = WorkflowGateway.local();
const scheduler = Scheduler.hatchet({ workflowEngine: engine });
application.provide(WorkflowEngine, engine);
application.provide(Scheduler, scheduler);
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, native);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, gateway);
  profile.provide(Scheduler, scheduler);
});

function itemLabel(id: string): string {
  return `item:${id}`;
}

export const LabelItem = application.workflow('native.scheduled-step.label.v1', {
  input: type({ id: 'string' }), output: type({ label: 'string' }),
}, { retries: 1 }, async function labelItem(input) {
  return { label: itemLabel(input.id) };
});

// Not a direct start: the schedule's closure carries the workflow registration into the generated runtime.
export const LabelItems = schedule({ id: 'native.scheduled-step.drive.v1', every: '1h' }, async function labelItems() {
  let labelled = 0;
  for (const id of ['first', 'second']) {
    if ((await LabelItem.run({ id })).label) labelled++;
  }
  return { labelled };
});
export const composition = application.composition;
