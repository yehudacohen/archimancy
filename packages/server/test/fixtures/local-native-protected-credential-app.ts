// Neutral public-authoring fixture: qualified private provider, scalar config, exact SecretRef and primary DB.
import { app, config, Database, defineApplicationCapabilityImplementation, defineApplicationProvider,
  defineApplicationProviderRuntime, IdentityProvider, privateProviderOperation, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
interface RemoteRecord { readonly kind: 'neutral-record-reader'; read(input: string): Promise<string>; }
const accepts = (value: unknown): value is RemoteRecord => value !== null && typeof value === 'object'
  && Reflect.get(value, 'kind') === 'neutral-record-reader' && typeof Reflect.get(value, 'read') === 'function';
const application = app('native-protected-input', { namespace: 'neutral-private-system' });
const Primary = TransactionalDatabase.named('primary');
const Reader = defineApplicationProvider<RemoteRecord>({ interface: 'RemoteRecord', version: 'v1', accepts }).named('external');
const primary = Database.postgres.local({ context: config.env('NEUTRAL_POSTGRES_CONTEXT'), image: `postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25439, containerName: 'neutral-private-db', volumeName: 'neutral-private-data' } });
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
const identity = IdentityProvider.fromEvidence(async () => undefined, {
  authenticateOptional: async () => ({ state: 'absent' }),
  handle: async () => new Response(null, { status: 404 }), ready: async () => undefined,
});
application.profile('local', profile => {
  profile.provide(Primary, primary); profile.provide(Reader, reader); profile.provide(IdentityProvider, identity);
});
application.model('Authority', { spec: type({ id: 'string' }), database: application.inject(Primary) });
const read = privateProviderOperation<RemoteRecord, [string], Promise<string>>(application.inject(Reader), 'read');
export const readRecord = application.http('api').post('read', '/read', { input: type({ value: 'string' }), output: type({ value: 'string' }) },
  async ({ input }) => ({ value: await read(input.value) })).public();
export const composition = application.composition;
