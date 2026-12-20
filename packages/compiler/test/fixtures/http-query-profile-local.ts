import { ApplicationHost, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { application } from './http-query-profile-application.js';
export { ReadEntry } from './http-query-profile-application.js';
application.profile('local', profile => {
  // The authored default database remains an explicit selected authority.
  profile.provide(TransactionalDatabase, Database.postgres.local());
  profile.provide(IdentityProvider, IdentityProvider.from(async function selectedIdentity() {
    throw new Error('selected-profile-identity-boundary');
  }));
  // Native model commands publish through an explicitly selected EventLog.
  profile.provide(EventLog, EventLog.jetStream({ name: 'profile-events' }));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'profile-web' }));
});
export const readApplication = application.composition;
