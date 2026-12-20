import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';

export const application = app('native-postgres-two-bindings');
const primary = Database.postgres.local({ context: 'primary' });
const audit = Database.postgres.local({ context: 'audit' });

application.profile('local', profile => {
  profile.provide(TransactionalDatabase.named('primary'), primary);
  profile.provide(TransactionalDatabase.named('audit'), audit);
});

export const composition = application.composition;
