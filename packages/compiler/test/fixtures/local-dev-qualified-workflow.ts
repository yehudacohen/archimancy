// Neutral compilation only. No workflow/identity/provider operation executes.
import { app, Database, TransactionalDatabase, defineApplicationCapabilityImplementation, IdentityProvider, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
const application=app('neutral-qualified-workflow',{ namespace:'neutral' });
const engine=WorkflowEngine.hatchet({ name:'neutral-qualified-engine',namespace:'neutral',provision:true,mode:'stack',
  worker:{ healthPort:24371,taskSlots:1,durableSlots:1,scaling:{ mode:'fixed' } } });
const gateway=WorkflowGateway.local();
// Public durable exports have a maintained schedule-control state dependency.
// These are declarations only: the compiler gate never starts/connects a DB.
const database=Database.postgres.local({ context:'inert-daemon',image:`docker.io/library/postgres@sha256:${'a'.repeat(64)}`,
  physical:{ port:24372,containerName:'inert-qualified-workflow-db',volumeName:'inert-qualified-workflow-data' } });
const databaseBinding=application.provide(TransactionalDatabase,database);
application.model('Authority',{ spec:type({ id:'string' }),database:databaseBinding });
application.provide(WorkflowEngine,engine);
const identity=defineApplicationCapabilityImplementation(IdentityProvider,{
  provider:{ package:'@inert/identity',export:'Identity.inProcess',version:'1.0.0' },
  configuration:{ kind:'inert-in-process-identity' },runtimeAdapter:'@inert/identity/runtime',
  readiness:'inert.identity.readiness/v1',lifecycle:'application',migration:'inert.identity.migration/v1',maturity:'experimental',
  value:IdentityProvider.from(async () => undefined),
});
application.provide(IdentityProvider,identity);
application.profile('local',profile => {
  profile.provide(TransactionalDatabase,database); profile.provide(WorkflowEngine,engine); profile.provide(WorkflowGateway,gateway); profile.provide(IdentityProvider,identity); });
export const Echo=application.workflow('neutral.qualified.echo.v1',{
  input:type({ id:'string' }),output:type({ id:'string' }),
},{ worker:{ group:'neutral-qualified-worker' } },async input => ({ id:input.id }));
export const composition=application.composition;
