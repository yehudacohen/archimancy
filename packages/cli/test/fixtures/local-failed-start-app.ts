// Neutral Local application for failed-start lifecycle tests: one owned
// PostgreSQL database, one model and one public route. Callers make the start
// fail by holding its database port and observe the CLI exit.
import { app, config, Database, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const name = 'neutral-failed-start';
const application = app(name);
// The route is public; no request carries identity evidence.
const identity = IdentityProvider.fromEvidence(async () => undefined, {
  authenticateOptional: async () => ({ state: 'absent' as const }),
  handle: async () => new Response(null, { status: 404 }),
  ready: async () => undefined,
});
application.provide(IdentityProvider, identity);
// Callers hold port 25461, so the start is refused before any image is pulled (the digest is a placeholder).
const database = Database.postgres.local({ context: config.env('ARCHIMANCY_FAILED_START_FIXTURE_CONTEXT'),
  image: `docker.io/library/postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25461, containerName: `${name}-postgres`, volumeName: `${name}-data` } });
application.model('Note', { spec: type({ text: 'string' }), database: application.provide(TransactionalDatabase, database) });
application.profile('local', profile => { profile.provide(IdentityProvider, identity); profile.provide(TransactionalDatabase, database); });
const api = application.http('api');
export const Echo = api.post('echo', '/echo', { input: type({ text: 'string' }), output: type({ text: 'string' }) },
  async ({ input }) => ({ text: input.text })).public();
export const composition = application.composition;
