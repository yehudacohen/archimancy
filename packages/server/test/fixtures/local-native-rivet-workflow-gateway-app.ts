import type { ApplicationIdentityAuthenticationResult, ApplicationIdentityProvider } from '@archimancy/archimancy';
// Neutral public authoring fixture: local Rivet workflows with WorkflowGateway.local and Scheduler.local.
import {
  ActorRuntime,
  app,
  Database,
  defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime,
  IdentityProvider,
  Scheduler,
  TransactionalDatabase,
  WorkflowEngine,
  WorkflowGateway,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('native-rivet-workflow-app');
const accepts = IdentityProvider.accepts;
if (!accepts) throw new Error('Missing neutral identity validator');
const privateIdentity = defineApplicationProviderRuntime(IdentityProvider, {
  implementation: 'neutral-rivet-workflow-identity',
  validate: accepts,
  construct: async (): Promise<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>> => ({
    kind: 'identity-provider',
    authenticationMode: 'provider-evidence',
    authenticate: async () => { throw new Error('Neutral fixture denies authentication'); },
    authenticateOptional: async () => { throw new Error('Neutral fixture denies optional authentication'); },
    handle: async () => new Response(null, { status: 404 }),
    ready: async () => {},
  }),
});
const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
  provider: { package: '@neutral/rivet-workflow', export: 'identity', version: '1.0.0' },
  configuration: { kind: 'neutral-rivet-workflow-identity' },
  runtimeAdapter: '@archimancy/identity/server',
  readiness: 'neutral.identity.ready.v1',
  lifecycle: 'external',
  migration: 'neutral.identity.migration.v1',
  maturity: 'experimental',
  value: privateIdentity,
});
const database = Database.postgres.local({
  context: 'inert-daemon',
  image: `docker.io/library/postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25445, containerName: 'inert-rivet-wf-db', volumeName: 'inert-rivet-wf-data' },
});
const binding = application.provide(TransactionalDatabase, database);
application.model('Authority', { spec: type({ id: 'string' }), database: binding });
const actorRuntime = ActorRuntime.rivet({ namespace: 'native-rivet-wf', pool: 'actors' });
const engine = WorkflowEngine.rivet({ actorRuntime, pool: 'workflows' });
const gateway = WorkflowGateway.local();
const localScheduler = Scheduler.local();
application.provide(ActorRuntime, actorRuntime);
application.provide(WorkflowEngine, engine);
application.provide(Scheduler, localScheduler);
application.profile('local', (profile) => {
  profile.provide(IdentityProvider, identity);
  profile.provide(TransactionalDatabase, database);
  profile.provide(ActorRuntime, actorRuntime);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, gateway);
  profile.provide(Scheduler, localScheduler);
});
const api = application.http('api');
export const Echo = application.workflow('native.rivet.echo.v1', {
  input: type({ id: 'string' }),
  output: type({ id: 'string', message: 'string' }),
}, { worker: { group: 'native-rivet-worker' }, retries: 1 }, async (input) => ({
  id: input.id,
  message: 'native rivet workflow is running',
}));
export const EchoWorkflow = api.post('echo-workflow', '/workflow-echo', {
  input: type({ id: 'string' }),
  output: type({ id: 'string', message: 'string' }),
}, async ({ input }) => Echo(input, { idempotencyKey: input.id }, { timeoutMs: 90000 })).public();
export const composition = application.composition;
