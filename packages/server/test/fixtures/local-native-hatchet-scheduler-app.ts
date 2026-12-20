import type { ApplicationIdentityProvider, ApplicationIdentityAuthenticationResult } from '@archimancy/archimancy';
// Neutral public authoring fixture; provider effects occur only in the explicit API lifetime e2e.
import { app, defineApplicationProviderRuntime, defineApplicationCapabilityImplementation, Database, IdentityProvider, Scheduler, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('native-http-application');
const accepts = IdentityProvider.accepts;
if (!accepts) throw new Error('Missing neutral identity validator');
const privateIdentity = defineApplicationProviderRuntime(IdentityProvider, {
  implementation: 'neutral-scheduler-identity', validate: accepts,
  construct: async (): Promise<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>> => ({ kind: 'identity-provider', authenticationMode: 'provider-evidence',
    authenticate: async () => { throw new Error('Neutral fixture denies authentication'); },
    authenticateOptional: async () => { throw new Error('Neutral fixture denies optional authentication'); }, handle: async () => new Response(null, { status: 404 }), ready: async () => {},
  }),
});
const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
  provider: { package: '@neutral/scheduler', export: 'identity', version: '1.0.0' },
  configuration: { kind: 'neutral-scheduler-identity' }, runtimeAdapter: '@archimancy/identity/server',
  readiness: 'neutral.identity.ready.v1', lifecycle: 'external', migration: 'neutral.identity.migration.v1',
  maturity: 'experimental', value: privateIdentity,
});
const database = Database.postgres.local({ context: 'inert-daemon', image: `docker.io/library/postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25439, containerName: 'inert-http-db', volumeName: 'inert-http-data' } });
const binding = application.provide(TransactionalDatabase, database);
application.model('Authority', { spec: type({ id: 'string' }), database: binding });
const engine = WorkflowEngine.hatchet({ name: 'native-lifetime-hatchet', namespace: 'default', provision: true, mode: 'stack',
  worker: { replicas: 1, taskSlots: 1, durableSlots: 1, healthPort: 8081, gracefulShutdownSeconds: 10, scaling: { mode: 'fixed' } } });
const gateway = WorkflowGateway.local();
application.provide(WorkflowEngine, engine);
const localScheduler = Scheduler.hatchet();
application.provide(Scheduler, localScheduler);
application.profile('local', profile => {
  profile.provide(IdentityProvider, identity);
  profile.provide(TransactionalDatabase, database);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, gateway);
  profile.provide(Scheduler, localScheduler);
});
const api = application.http('api');
export const Echo = application.workflow('native.lifetime.echo.v1', {
  input: type({ id: 'string' }), output: type({ id: 'string', message: 'string' }),
}, { worker: { group: 'native-lifetime-worker' }, retries: 1 }, async input => ({ id: input.id, message: 'native workflow is running' }));
export const EchoWorkflow = api.post('echo-workflow', '/workflow-echo', {
  input: type({ id: 'string' }), output: type({ id: 'string', message: 'string' }),
}, async ({ input }) => Echo(input, { idempotencyKey: input.id }, { timeoutMs: 90000 })).public();
export const Ping = api.post('ping', '/ping', {
  input: type({}), output: type({ message: 'string' }),
}, async () => ({ message: 'generated application is running' })).public();
export const composition = application.composition;
