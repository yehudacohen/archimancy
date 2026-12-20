import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { app, applicationGraphFor, Database, defineApplicationCapabilityImplementation,
  defineApplicationProvider, defineApplicationProviderRuntime, IdentityProvider,
  privateProviderOperation, TransactionalDatabase } from '@archimancy/archimancy';
import { applicationImplementationGraphSelection, applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { type } from 'arktype';
import { expect, it, vi } from 'vitest';
import { applicationInProcessImplementationDependencies } from '@archimancy/deployment-compiler/implementation-contributions';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import * as observedEsbuild from '../src/bundling/observed-esbuild.js';

interface Probe { readonly kind: 'native-private-probe'; read(input: string): Promise<string>; }
const accepts = (value: unknown): value is Probe => value !== null && typeof value === 'object'
  && Reflect.get(value, 'kind') === 'native-private-probe';

function fixture(lifecycle: 'application' | 'external') {
  const application = app('native-private-postgres-slot');
  const Primary = TransactionalDatabase.named('primary');
  const ProbeProvider = defineApplicationProvider<Probe>({ interface: 'NativePrivateProbe', version: 'v1', accepts }).named('primary');
  const native = Database.postgres.local({ context: 'inert-native', image: `registry.example/postgres@sha256:${'a'.repeat(64)}`,
    physical: { port: 24211, containerName: 'inert-private-slot', volumeName: 'inert-private-slot-data' } });
  const probe = defineApplicationCapabilityImplementation(ProbeProvider, {
    provider: { package: '@example/native-private-probe', export: 'create', version: '1.0.0' },
    configuration: { kind: 'native-private-probe' }, runtimeAdapter: '@example/native-private-probe/runtime',
    readiness: 'probe.ready.v1', lifecycle, maturity: 'beta', migration: 'probe.migration.v1',
    value: defineApplicationProviderRuntime(ProbeProvider, {
      implementation: 'native-private-probe', validate: accepts, postgres: { primary: Primary },
      parameters: { kind: 'native-private-probe' },
      construct: async (runtime): Promise<Probe> => ({ kind: 'native-private-probe',
        read(input: string) {
          return runtime.postgres.primary.transaction(async db => {
            await db.execute('select 1');
            return `${runtime.postgres.primary.database}:${input}`;
          });
        } }),
    }),
  });
  application.profile('local', profile => {
    profile.provide(Primary, native); profile.provide(ProbeProvider, probe);
    profile.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
  });
  application.model('Authority', { spec: type({ id: 'string' }), database: application.inject(Primary) });
  const read = privateProviderOperation<Probe, [string], Promise<string>>(application.inject(ProbeProvider), 'read');
  application.http('probe').post('read', '/read', {
    input: type({ value: 'string' }), output: type({ value: 'string' }), __generatedBindings: { read },
  }, async ({ input }) => ({ value: await read(input.value) })).public();
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing authored graph');
  const plan = application.implementationPlan('local');
  captureDiscoveredApplicationProfileAuthority(authored);
  const selected = applicationImplementationGraphSelection(authored, plan, { materializeRuntimeConnections: true });
  expect(inheritSelectedApplicationAssemblyProfileAuthority(authored, selected.graph, 'local', ['local'],
    selected.bindings.map(binding => {
      const implementation = plan.implementations.find(candidate => candidate.id === binding.implementationId);
      if (!implementation) throw new Error('Missing selected implementation');
      return { ...binding, profileDigest: plan.profile.digest, configurationDigest: implementation.identity.configurationDigest };
    }), plan)).toBe(true);
  return { graph: selected.graph, plan };
}

it.each(['external', 'application'] as const)('lowers a %s private primary dependency to the same native runtime binding, without a Kubernetes Secret fallback', async lifecycle => {
  const { graph, plan } = fixture(lifecycle);
  const root = await mkdtemp(join(tmpdir(), 'archimancy-native-private-slot-'));
  const entrypoint = new URL('./native-private-postgres-slot.vertical.test.ts', import.meta.url).pathname;
  const bundle = vi.spyOn(observedEsbuild, 'build');
  try {
    const connections = applicationImplementationRuntimeConnections(graph, plan);
    const privateSlot = connections.find(connection => connection.consumerKind === 'provider');
    const modelSlot = connections.find(connection => connection.consumerKind === 'model');
    if (!privateSlot || !modelSlot) throw new Error('Missing selected slots');
    expect(privateSlot.implementationId).toBe(modelSlot.implementationId);
    expect(privateSlot.consumerNodeId).toMatch(/^private-postgres:/u);
    const owner = plan.implementations.find(member => member.privateRuntime?.postgres.length);
    if (!owner) throw new Error('Missing private runtime owner');
    if (lifecycle === 'application') {
      expect(applicationInProcessImplementationDependencies(owner, plan.dependencies)).toBeUndefined();
      expect(applicationInProcessImplementationDependencies(owner, plan.dependencies, [privateSlot])).toEqual([]);
      expect(applicationInProcessImplementationDependencies(owner, plan.dependencies, [privateSlot, privateSlot])).toEqual([]);
      for (const changed of [[], [modelSlot], [privateSlot, { ...privateSlot, implementationId: 'foreign' }],
        [{ ...privateSlot, providerNodeId: 'provider:foreign' }],
        [{ ...privateSlot, connectionEnvName: 'UNSELECTED_DATABASE' }]]) {
        expect(applicationInProcessImplementationDependencies(owner, plan.dependencies, changed)).toBeUndefined();
      }
    }

    const artifacts = await emitGeneratedApplicationHttpServers({ graph, outDir: root, entrypoint, executionTarget: 'local' });
    expect(artifacts).toHaveLength(1);
    const emitted = bundle.mock.calls.find(([options]) => options.outdir === root && Array.isArray(options.entryPoints)
      && options.entryPoints.some(entry => typeof entry === 'object' && entry.out === 'probe/http'));
    expect(emitted?.[0].nodePaths?.[0]).toBe(join(dirname(entrypoint), 'node_modules'));
    expect(artifacts[0]?.databaseConsumerNodeIds).toContain(privateSlot.consumerNodeId);
    const source = await readFile(join(root, 'probe', 'http.generated.ts'), 'utf8');
    expect(source).toContain(`createPrivateProviderPostgresFromEnvironment(${JSON.stringify(privateSlot.connectionEnvName)}`);
    expect(source).toContain("import { createApplicationProviderPrivatePostgresRuntime } from '@archimancy/runtime-postgres/sql';");
    expect(source).toContain('providerPrivateSqlClients.push(owner)');
    // The startup-failure line names the failing dependency and a bounded cause, not only the message.
    expect(source).toContain("event: 'archimancy-http-startup-failure', dependency: startupDependency");
    expect(source).toContain("for (const key of ['name', 'code', 'errno', 'syscall', 'hostname', 'address', 'port', 'message'])");
    expect(source).not.toContain('inert-private-slot-app');
    await expect(emitGeneratedApplicationHttpServers({ graph, outDir: join(root, 'kubernetes'),
      entrypoint: new URL('./native-private-postgres-slot.vertical.test.ts', import.meta.url).pathname,
      executionTarget: 'kubernetes' })).rejects.toThrow(/native|Native|Kubernetes|kubernetes/u);
  } finally { bundle.mockRestore(); await rm(root, { recursive: true, force: true }); }
});
