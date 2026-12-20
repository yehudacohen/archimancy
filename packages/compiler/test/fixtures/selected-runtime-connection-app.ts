import { app, Database, EventLog, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';

export const application = app('selected-runtime-connection');
const Primary = TransactionalDatabase.named('primary');
const Rights = TransactionalDatabase.named('rights');
const primary = Database.postgres.local({ context: 'primary' });
const rights = Database.postgres.local({ context: 'rights' });
const selectedPostgres = Database.postgres({
  clusterName: 'selected-runtime-postgres', namespace: 'selected-runtime-system', database: 'selected_runtime',
  connectionSecret: { apiVersion: 'v1', kind: 'Secret', name: 'selected-runtime-postgres-app', namespace: 'selected-runtime-system' },
  connectionSecretKey: 'application-uri',
});
const primaryBinding = application.provide(Primary, primary);
const rightsBinding = application.provide(Rights, rights);
application.model('PrimaryRecord', { spec: type({ id: 'string' }), database: primaryBinding });
application.model('RightsRecord', { spec: type({ id: 'string' }), database: rightsBinding });
application.profile('starter', profile => {
  profile.provide(Primary, primary);
  profile.provide(Rights, rights);
});
application.profile('developer', profile => {
  profile.provide(Primary, primary);
  // An unrelated valid provider must not mask the missing database binding.
  profile.provide(EventLog, EventLog.jetStream());
});
application.profile('postgres', profile => {
  profile.provide(Primary, selectedPostgres);
  profile.provide(Rights, selectedPostgres);
});
export const composition = application.composition;
