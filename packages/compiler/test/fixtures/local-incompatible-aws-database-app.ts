import { AWS, app, Database, secret, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';

export const application = app('local-incompatible-aws-database');
const account = AWS.account({ accountId: '000000000001',
  region: 'us-east-1', credentials: secret.env('C1509_UNUSED_CREDENTIALS') });
const Primary = TransactionalDatabase.named('primary');
const Rights = TransactionalDatabase.named('rights');
const primary = Database.auroraPostgres({ account, database: 'primary' });
const rights = Database.auroraPostgres({ account, database: 'rights' });
const primaryBinding = application.provide(Primary, primary);
const rightsBinding = application.provide(Rights, rights);
application.model('PrimaryRecord', { spec: type({ id: 'string' }), database: primaryBinding });
application.model('RightsRecord', { spec: type({ id: 'string' }), database: rightsBinding });
application.profile('starter', profile => {
  profile.provide(Primary, primary);
  profile.provide(Rights, rights);
});
export const composition = application.composition;
