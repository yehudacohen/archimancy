// Neutral public-authoring fixture: a feed source adapter reaching a qualified private provider with an exact SecretRef.
// An authenticated route polls the feed, so a real Local run proves the worker's bound operation and credential.
import { app, ApplicationHost, config, Database, defineApplicationCapabilityImplementation, defineApplicationProvider,
  defineApplicationProviderRuntime, feed, IdentityProvider, privateProviderOperation, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
interface RemoteRecord { readonly kind: 'neutral-record-reader'; read(input: string): Promise<string>; }
const accepts = (value: unknown): value is RemoteRecord => value !== null && typeof value === 'object'
  && Reflect.get(value, 'kind') === 'neutral-record-reader' && typeof Reflect.get(value, 'read') === 'function';
const application = app('native-protected-feed', { namespace: 'neutral-private-system' });
const Primary = TransactionalDatabase.named('primary');
const Reader = defineApplicationProvider<RemoteRecord>({ interface: 'RemoteRecord', version: 'v1', accepts }).named('external');
const primary = Database.postgres.local({ context: config.env('NEUTRAL_POSTGRES_CONTEXT'), image: `postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25442, containerName: 'neutral-private-feed-db', volumeName: 'neutral-private-feed-data' } });
const runtime = defineApplicationProviderRuntime(Reader, {
  implementation: 'neutral-record-reader', validate: accepts,
  credentials: { accessToken: { secret: { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-private-system',
    name: 'neutral-provider-token' }, key: 'accessToken' } },
  configuration: { endpoint: config.env.url('NEUTRAL_RECORD_ENDPOINT'), partition: config.env('NEUTRAL_RECORD_PARTITION'),
    enabled: config.env.boolean('NEUTRAL_RECORD_ENABLED', { default: false }) },
  postgres: { primary: Primary },
  // typecast: preserve the literal discriminant required by the actual public accepts guard.
  construct: async input => ({ kind: 'neutral-record-reader' as const,
    async read(value: string) {
      if (!input.credentials.accessToken || !input.configuration.endpoint || !input.postgres.primary.database) {
        throw new Error('Missing neutral private inputs');
      }
      return input.configuration.partition + ':' + value;
    },
  }),
});
const reader = defineApplicationCapabilityImplementation(Reader, {
  provider: { package: '@neutral/protected-input', export: 'reader', version: '1.0.0' },
  configuration: { kind: 'neutral-record-reader' }, runtimeAdapter: '@neutral/protected-input/runtime',
  readiness: 'neutral.reader.ready.v1', lifecycle: 'external', migration: 'neutral.reader.migration.v1',
  maturity: 'experimental', value: runtime,
});
// Each identity callback is captured on its own, so each one carries its evidence.
const identity = IdentityProvider.fromEvidence(async (request: Request) => request.headers.get('x-native-test-identity') !== 'native-user' ? undefined : {
  kind: 'provider-identity-evidence' as const,
  principal: { id: 'native-user', kind: 'human' as const, authenticationMethod: 'fixture-header', audience: ['native-protected-feed'],
    identity: { id: 'fixture:native-user', kind: 'human' as const, issuer: 'native-fixture', subject: 'native-user' } },
  trustedContext: { nativeFixture: true },
}, {
  authenticateOptional: async (request: Request) => request.headers.get('x-native-test-identity') !== 'native-user' ? { state: 'absent' as const } : {
    state: 'authenticated' as const,
    admission: { kind: 'provider-identity-evidence' as const,
      principal: { id: 'native-user', kind: 'human' as const, authenticationMethod: 'fixture-header', audience: ['native-protected-feed'],
        identity: { id: 'fixture:native-user', kind: 'human' as const, issuer: 'native-fixture', subject: 'native-user' } },
      trustedContext: { nativeFixture: true } },
  },
  handle: async () => new Response(null, { status: 404 }), ready: async () => undefined,
});
application.profile('local', profile => {
  profile.provide(Primary, primary); profile.provide(TransactionalDatabase, primary); profile.provide(Reader, reader);
  profile.provide(IdentityProvider, identity);
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'neutral-protected-feed-host' }));
});
application.provide(TransactionalDatabase, primary);
// The identity evidence authority lives in the primary database, which a model selects.
application.model('Authority', { spec: type({ id: 'string' }), database: application.inject(Primary) });
const read = privateProviderOperation<RemoteRecord, [string], Promise<string>>(application.inject(Reader), 'read');
export const Records = feed('neutral.records.v1', {
  item: type({ id: 'string' }),
  key: record => record.id,
  poll: { fetch: async ({ cursor }) => ({ items: [{ id: await read(cursor ?? 'start') }], cursor: 'after-start' }) },
  resync: { page: async () => ({ items: [], done: true }) },
  async handle() {},
});
const api = application.http('api');
// A source adapter that breaks the page shape: an untyped source answering a different document.
export const Broken = feed('neutral.broken.v1', {
  item: type({ id: 'string' }),
  key: record => record.id,
  poll: { fetch: async () => JSON.parse('{"entries":[{"id":"neutral-private-value"}]}') },
  resync: { page: async () => ({ items: [], done: true }) },
  async handle() {},
});
export const PollBroken = api.post('poll-broken', '/broken-poll', {
  input: type({}), output: type({ handled: 'number' }),
  authorize: (_request, { principal }) => principal.identity?.subject === 'native-user',
}, async () => ({ handled: (await Broken.poll()).handled }));
// The route reaches no provider; the feed worker it calls does.
export const PollRecords = api.post('poll-records', '/records-poll', {
  input: type({}), output: type({ handled: 'number', pages: 'number', 'cursor?': 'string' }),
  authorize: (_request, { principal }) => principal.identity?.subject === 'native-user',
}, async () => {
  const { handled, pages, cursor } = await Records.poll();
  return { handled, pages, ...(cursor === undefined ? {} : { cursor }) };
});
export const composition = application.composition;
