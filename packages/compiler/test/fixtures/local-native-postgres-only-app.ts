import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';

export const application = app('native-postgres-only');
const database = Database.postgres.local({ context: 'owned-context' });
application.profile('local', profile => profile.provide(TransactionalDatabase, database));
export const composition = application.composition;
