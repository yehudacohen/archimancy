// Neutral authored Local query-receiver profile; no infrastructure is executed.
import { ApplicationHost, ContainerRegistry, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { application } from './http-query-profile-application.js';
application.profile('reader-local', profile => {
  profile.provide(TransactionalDatabase, Database.postgres.local({ context: 'neutral-reader-fixture' }));
  const events = EventLog.jetStream({ name: 'neutral-reader-events', provision: true });
  profile.provide(EventLog, events);
  profile.provide(EventLog.named('primary'), events);
  profile.provide(ContainerRegistry, ContainerRegistry.local());
  profile.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'neutral-reader-host' }));
});
application.profile('reader-cluster', profile => {
  profile.provide(TransactionalDatabase, Database.postgres({ name: 'neutral-reader-db', namespace: 'default' }));
  const events = EventLog.jetStream({ name: 'neutral-reader-events', namespace: 'default', provision: true });
  profile.provide(EventLog, events);
  profile.provide(EventLog.named('primary'), events);
  profile.provide(ContainerRegistry, ContainerRegistry.local());
  profile.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'neutral-reader-host', namespace: 'default' }));
});
export { ReadEntry } from './http-query-profile-application.js';
export const readApplication = application.composition;
