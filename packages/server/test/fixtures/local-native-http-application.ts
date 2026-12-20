import { app, Database, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('native-http-application');
const authenticate = async (request: Request) => {
  if (request.headers.get('x-native-test-identity') !== 'native-user') return undefined;
  const evidence: NonNullable<Awaited<ReturnType<Parameters<typeof IdentityProvider.fromEvidence>[0]>>> =
    { kind: 'provider-identity-evidence',
    principal: { id: 'native-user', kind: 'human', authenticationMethod: 'fixture-header',
      audience: ['native-http-application'],
      identity: { id: 'fixture:native-user', kind: 'human', issuer: 'native-fixture', subject: 'native-user' } },
    trustedContext: { nativeFixture: true } };
  return evidence;
};
const identity = IdentityProvider.fromEvidence(authenticate, {
  authenticateOptional: async (request: Request): Promise<import('@archimancy/archimancy').ApplicationOptionalIdentityResult> => {
    if (request.headers.get('x-native-test-identity') !== 'native-user') return { state: 'absent' };
    return { state: 'authenticated', admission: { kind: 'provider-identity-evidence',
      principal: { id: 'native-user', kind: 'human', authenticationMethod: 'fixture-header',
        audience: ['native-http-application'],
        identity: { id: 'fixture:native-user', kind: 'human', issuer: 'native-fixture', subject: 'native-user' } },
      trustedContext: { nativeFixture: true } } };
  },
  handle: async () => new Response(null, { status: 404 }),
  ready: async () => undefined,
});
application.provide(IdentityProvider, identity);
const database = Database.postgres.local({ context: 'inert-daemon', image: `docker.io/library/postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25439, containerName: 'inert-http-db', volumeName: 'inert-http-data' } });
const binding = application.provide(TransactionalDatabase, database);
application.model('Authority', { spec: type({ id: 'string' }), database: binding });
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, database);
  profile.provide(IdentityProvider, identity);
});
export const Ping = application.http('api').post('ping', '/ping', {
  input: type({}), output: type({ message: 'string' }),
}, async () => ({ message: 'generated application is running' })).public();
export const composition = application.composition;
