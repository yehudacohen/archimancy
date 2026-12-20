import { app, Database, defineApplicationCapabilityImplementation, defineApplicationProvider,
  defineApplicationProviderRuntime, IdentityProvider, privateProviderOperation, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';

interface Probe { readonly kind: 'native-private-probe'; read(input: string): Promise<string>; }
const accepts = (value: unknown): value is Probe => value !== null && typeof value === 'object'
  && Reflect.get(value, 'kind') === 'native-private-probe';

export const application = app('native-private-postgres-slot');
const Primary = TransactionalDatabase.named('primary');
const ProbeProvider = defineApplicationProvider<Probe>({ interface: 'NativePrivateProbe', version: 'v1', accepts }).named('primary');
const native = Database.postgres.local({ context: 'inert-native', image: `registry.example/postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 24211, containerName: 'inert-private-slot', volumeName: 'inert-private-slot-data' } });
const probe = defineApplicationCapabilityImplementation(ProbeProvider, {
  provider: { package: '@example/native-private-probe', export: 'create', version: '1.0.0' },
  configuration: { kind: 'native-private-probe' }, runtimeAdapter: '@example/native-private-probe/runtime',
  readiness: 'probe.ready.v1', lifecycle: 'application', maturity: 'beta', migration: 'probe.migration.v1',
  value: defineApplicationProviderRuntime(ProbeProvider, {
    implementation: 'native-private-probe', validate: accepts, postgres: { requestControl: Primary },
    parameters: { kind: 'native-private-probe' },
    construct: async (runtime): Promise<Probe> => ({ kind: 'native-private-probe',
      async read(input: string) { return `${runtime.postgres.requestControl.database}:${input}`; } }),
  }),
});
application.profile('local', profile => {
  profile.provide(Primary, native); profile.provide(ProbeProvider, probe);
  profile.provide(IdentityProvider, IdentityProvider.fromEvidence(async () => undefined, {
    authenticateOptional: async () => ({ state: 'absent' }),
    handle: async () => new Response(null, { status: 404 }), ready: async () => undefined,
  }));
});
application.model('Authority', { spec: type({ id: 'string' }), database: application.inject(Primary) });
const read = privateProviderOperation<Probe, [string], Promise<string>>(application.inject(ProbeProvider), 'read');
export const Read = application.http('probe').post('read', '/read', {
  input: type({ value: 'string' }), output: type({ value: 'string' }),
}, async ({ input }) => ({ value: await read(input.value) })).public();

export const composition = application.composition;
