// Public authoring only: no runtime/provider invocation occurs during discovery.
import { app, Database, event, Scheduler, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('native-workflow-credential-consumers');
const native = Database.postgres.local({ context: 'inert-daemon' });
const databaseProvider = application.provide(TransactionalDatabase, native);
application.model('Authority', { spec: type({ id: 'string' }), database: databaseProvider });
const database = application.database.bind('stream-state', { provider: databaseProvider, schema: {} });
const engine = WorkflowEngine.hatchet({ name: 'native-credential-engine', namespace: 'default', mode: 'stack' });
const gateway = WorkflowGateway.local();
application.provide(WorkflowEngine, engine);
const Polling = Scheduler.named('native-polling');
const polling = Scheduler.hatchet({ workflowEngine: engine });
application.provide(Polling, polling);
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, native);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, gateway);
  profile.provide(Polling, polling);
});
export const Echo = application.workflow('native.credential.echo.v1', {
  input: type({ id: 'string' }), output: type({ id: 'string' }),
}, { retries: 1 }, async input => ({ id: input.id }));
const Requested = event('native.credential.requested.v1', { payload: type({ id: 'string' }) });
const requests = application.stream(Requested, { database, retention: { maxAgeSeconds: 3600 },
  partitionBy: ({ id }) => id, authorize: () => false });
requests.process('native-credential-target', { schedules: { echo: Echo } }, async (request, context) => {
  await context.schedules.echo.reconcile({ id: request.id, expression: '0 * * * *', revision: 'inert-v1',
    enabled: true, input: { id: request.id } });
});
export const Poll = Polling.schedule({ id: 'native.credential.poll.v1', every: '1h' },
  async context => ({ occurrenceId: context.occurrenceId }));
export const composition = application.composition;
