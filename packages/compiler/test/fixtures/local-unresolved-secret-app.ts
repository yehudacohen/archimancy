import { app, Database, secret, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';

export const application = app('local-unresolved-secret');
const Primary = TransactionalDatabase.named('primary');
const implementation = Database.externalPostgres({
  name: 'neutral-external', namespace: 'neutral', host: '127.0.0.1', port: 5432,
  database: 'neutral', user: secret.env('C1499_UNSET_POSTGRES_USER'),
  password: secret.env('C1499_UNSET_POSTGRES_PASSWORD'),
});
const primary = application.provide(Primary, implementation);
application.model('Record', { spec: type({ id: 'string' }), database: primary });
application.profile('local', profile => profile.provide(Primary, implementation));
export const composition = application.composition;
