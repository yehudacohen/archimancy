import {
  app, ApplicationHost, Database, EventLog, IdentityProvider, sdk,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { AgenticStarter } from '@archimancy/start-agentic';

const application = app('source-map-profile-fixture', {
  namespace: 'source-map-profile-fixture',
});
const database = Database.postgres.local();
const events = EventLog.jetStream();
const identity = AgenticStarter.identity({ identitySchema: '{"type":"object"}', issuer: 'https://identity.example.test' }, {
  application: 'source-map-profile-fixture', namespace: 'source-map-profile-fixture',
});
const host = ApplicationHost.managed({
  name: 'source-map-profile-fixture-app', namespace: 'source-map-profile-fixture',
});
const spec = {
  kind: 'jsonSchema' as const,
  ref: { kind: 'jsonSchema' as const, exportName: 'PreflightSpec' },
  schema: { type: 'object', properties: {} },
};
const status = {
  kind: 'jsonSchema' as const,
  ref: { kind: 'jsonSchema' as const, exportName: 'PreflightStatus' },
  schema: { type: 'object', properties: {} },
};
const Preflight = sdk.crd({ apiVersion: 'preflight.archimancy.com/v1alpha1', kind: 'Preflight', spec, status });
const operator = sdk.operator({
  name: 'preflight-operator',
  deployment: { namespace: 'source-map-profile-fixture', replicas: 1 },
  resources: { Preflight }, handlers: [Preflight.on.reconcile(() => {})],
});
application.operator(operator, { namespace: 'source-map-profile-fixture', replicas: 1 });

application.assemblyProfiles.profile('local', profile => {
  profile.defaults({ retention: 'retain', deletionApproval: 'required' });
  profile.provide(TransactionalDatabase.named('primary'), database);
  profile.provide(TransactionalDatabase, database);
  profile.provide(EventLog.named('primary'), events);
  profile.provide(EventLog, events);
  profile.provide(IdentityProvider.named('primary'), identity);
  profile.provide(IdentityProvider, identity);
  profile.provide(ApplicationHost, host);
});

export const localStack = application.composition;
