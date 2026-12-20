// Public authoring only: a workflow started on a cron through the private Local workflow gateway.
import { app, Database, Scheduler, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('native-cron-workflow', { namespace: 'cron-system' });
const native = Database.postgres.local({ context: 'inert-daemon' });
const databaseProvider = application.provide(TransactionalDatabase, native);
application.model('Item', { spec: type({ id: 'string' }), database: databaseProvider });
const engine = WorkflowEngine.hatchet({ name: 'native-cron-engine', namespace: 'cron-system', mode: 'stack' });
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
export const Expire = application.workflow('native.cron.expire.v1', { input: type({}), output: type({ expired: 'number' }) }, {
  crons: [{ name: 'expiry', expression: '0 * * * *', input: {} }],
}, async () => ({ expired: 0 }));
export const composition = application.composition;
