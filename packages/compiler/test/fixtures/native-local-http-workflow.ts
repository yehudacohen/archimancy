// Neutral public authoring fixture; provider effects occur only in the explicit API lifetime e2e.
import { app, Database, IdentityProvider, Scheduler, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('native-http-application');
application.provide(IdentityProvider, IdentityProvider.fromEvidence(async request => {
  if (request.headers.get('x-native-test-identity') !== 'native-user') return undefined;
  const evidence: NonNullable<Awaited<ReturnType<Parameters<typeof IdentityProvider.fromEvidence>[0]>>> =
    { kind: 'provider-identity-evidence',
    principal: { id: 'native-user', kind: 'human', authenticationMethod: 'fixture-header',
      audience: ['native-http-application'],
      identity: { id: 'fixture:native-user', kind: 'human', issuer: 'native-fixture', subject: 'native-user' } },
    trustedContext: { nativeFixture: true } };
  return evidence;
}));
const database = Database.postgres.local({ context: 'inert-daemon', image: `docker.io/library/postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25439, containerName: 'inert-http-db', volumeName: 'inert-http-data' } });
const binding = application.provide(TransactionalDatabase, database);
application.model('Authority', { spec: type({ id: 'string' }), database: binding });
const engine = WorkflowEngine.hatchet({ name: 'native-lifetime-hatchet', namespace: 'default', provision: true, mode: 'stack',
  worker: { replicas: 1, taskSlots: 1, durableSlots: 1, healthPort: 8081, gracefulShutdownSeconds: 10, scaling: { mode: 'fixed' } } });
const gateway = WorkflowGateway.local();
application.provide(WorkflowEngine, engine);
const localScheduler = Scheduler.local();
application.provide(Scheduler, localScheduler);
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, database);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, gateway);
  profile.provide(Scheduler, localScheduler);
});
const api = application.http('api');
export const Echo = application.workflow('native.lifetime.echo.v1', {
  input: type({ id: 'string' }), output: type({ id: 'string', message: 'string' }),
}, { worker: { group: 'native-lifetime-worker' }, retries: 1 }, async input => ({ id: input.id, message: 'native workflow is running' }));
export const echoWorkflow = api.post('echo-workflow', '/workflow-echo', {
  input: type({ id: 'string' }), output: type({ id: 'string', message: 'string' }),
}, async ({ input }) => Echo(input, { idempotencyKey: input.id }, { timeoutMs: 90000 })).public();
export const startEchoWorkflow = api.post('start-echo-workflow', '/workflow-start', {
  input: type({ id: 'string' }), output: type({ workflowRunId: 'string' }),
}, async ({ input }) => ({ workflowRunId: (await Echo.start(input, { idempotencyKey: input.id })).id })).public();
export const ping = api.post('ping', '/ping', {
  input: type({}), output: type({ message: 'string' }),
}, async () => ({ message: 'generated application is running' })).public();
export const composition = application.composition;
