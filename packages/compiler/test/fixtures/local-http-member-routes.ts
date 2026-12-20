// Neutral typed HTTP application for in-place Local route replacement. Its
// edited twin (`local-http-member-routes-edited.ts`) changes one route body and
// a helper in the same module; everything else is identical.
import { app, Database, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { shout } from './local-http-member-helper.js';

const application = app('local-http-member-routes');
const identity = IdentityProvider.fromEvidence(async request => request.headers.get('x-neutral-identity') !== 'reader' ? undefined : {
  kind: 'provider-identity-evidence' as const, trustedContext: {},
  principal: { id: 'reader', kind: 'human' as const, authenticationMethod: 'fixture-header', audience: ['local-http-member-routes'],
    identity: { id: 'fixture:reader', kind: 'human' as const, issuer: 'neutral-fixture', subject: 'reader' } } });
const database = Database.postgres.local({ context: 'inert-daemon', image: `docker.io/library/postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25441, containerName: 'inert-http-member-db', volumeName: 'inert-http-member-data' } });
application.model('Authority', { spec: type({ id: 'string' }), database: application.provide(TransactionalDatabase, database) });
application.provide(IdentityProvider, identity);
application.profile('local', profile => { profile.provide(IdentityProvider, identity); profile.provide(TransactionalDatabase, database); });
const prefix = 'hello';
function greeting(name: string): string {
  return `${prefix} ${name}`;
}
const api = application.http('api');
export const Greet = api.post('greet', '/greet', { input: type({ name: 'string' }), output: type({ message: 'string' }) },
  async ({ input }) => ({ message: greeting(shout(input.name)) })).public();
export const Sibling = api.post('sibling', '/sibling', { input: type({}), output: type({ message: 'string' }) },
  async () => ({ message: 'sibling' })).public();
export const composition = application.composition;
