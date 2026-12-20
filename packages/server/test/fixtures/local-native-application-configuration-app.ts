// Neutral public-authoring fixture: an application-owned private provider whose typed,
// non-secret configuration is config.env values (two required, two optional), constructed in the HTTP workload.
import { app, config, Database, defineApplicationCapabilityImplementation, defineApplicationProvider,
  defineApplicationProviderRuntime, IdentityProvider, privateProviderOperation, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
interface RemoteRecord { readonly kind: 'neutral-record-reader'; read(input: string): Promise<string>; }
const accepts = (value: unknown): value is RemoteRecord => value !== null && typeof value === 'object'
  && Reflect.get(value, 'kind') === 'neutral-record-reader' && typeof Reflect.get(value, 'read') === 'function';
const application = app('native-application-configuration', { namespace: 'neutral-private-system' });
const Primary = TransactionalDatabase.named('primary');
const Reader = defineApplicationProvider<RemoteRecord>({ interface: 'RemoteRecord', version: 'v1', accepts }).named('owned');
const primary = Database.postgres.local({ context: config.env('NEUTRAL_POSTGRES_CONTEXT'), image: `postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25441, containerName: 'neutral-owned-db', volumeName: 'neutral-owned-data' } });
const runtime = defineApplicationProviderRuntime(Reader, {
  implementation: 'neutral-owned-configured-reader', validate: accepts,
  configuration: { origin: config.env.url('NEUTRAL_RECORD_ORIGIN'), bucket: config.env('NEUTRAL_RECORD_BUCKET'),
    directory: config.env.optional('NEUTRAL_RECORD_DIRECTORY'), callback: config.env.url.optional('NEUTRAL_RECORD_CALLBACK') },
  // typecast: preserve the literal discriminant required by the actual public accepts guard.
  construct: async input => ({ kind: 'neutral-record-reader' as const,
    async read(value: string) {
      const { origin, bucket, directory, callback } = input.configuration;
      return ['read', value, origin, bucket, directory ?? 'no-directory', callback ?? 'no-callback'].join(':');
    },
  }),
});
const reader = defineApplicationCapabilityImplementation(Reader, {
  provider: { package: '@neutral/owned-input', export: 'reader', version: '1.0.0' },
  configuration: { kind: 'neutral-owned-configured-reader' }, runtimeAdapter: '@neutral/owned-input/runtime',
  readiness: 'neutral.reader.ready.v1', lifecycle: 'application', migration: 'neutral.reader.migration.v1',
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
