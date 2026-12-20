import { app, ApplicationHost, type ApplicationIdentityProvider, Database, defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('native-http-application');
const accepts = IdentityProvider.accepts;
if (!accepts) throw new Error('Missing neutral identity validator');
const privateIdentity = defineApplicationProviderRuntime(IdentityProvider, {
  implementation: 'neutral-migration-identity', validate: accepts,
  construct: async (): Promise<ApplicationIdentityProvider> => ({
    kind: 'identity-provider', authenticationMode: 'provider-evidence',
    authenticate: async () => { throw new Error('Neutral fixture denies authentication'); },
    authenticateOptional: async () => ({ state: 'absent' }),
    handle: async () => new Response(null, { status: 404 }),
    ready: async () => {},
  }),
});
const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
  provider: { package: '@neutral/migration', export: 'identity', version: '1.0.0' },
  configuration: { kind: 'neutral-migration-identity' }, runtimeAdapter: '@archimancy/identity/server',
  readiness: 'neutral.identity.ready.v1', lifecycle: 'external', migration: 'neutral.identity.migration.v1',
  maturity: 'experimental', value: privateIdentity,
});
const database = Database.postgres.local({ context: 'inert-daemon', image: `docker.io/library/postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25439, containerName: 'inert-http-db', volumeName: 'inert-http-data' } });
const provider = application.provide(TransactionalDatabase, database);
application.profile('local', profile => {
  profile.provide(IdentityProvider, identity);
  profile.provide(TransactionalDatabase, database);
  profile.provide(EventLog, EventLog.jetStream({ name: 'native-migration-events', namespace: 'native-migration-system' }));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'native-migration-host' }));
});
const records = pgTable('native_records', { id: text('id').primaryKey() });
const relational = application.database.bind('records', { provider, schema: { records },
  migrations: { path: './native-local-http-migrations', afterFramework: { path: './native-local-http-after.sql' } } });
application.model(records, { name: 'Record', database: relational });
export const Ping = application.http('api').post('ping', '/ping', {
  input: type({}), output: type({ message: 'string' }),
}, async () => ({ message: 'generated application is running' })).public();
export const composition = application.composition;
