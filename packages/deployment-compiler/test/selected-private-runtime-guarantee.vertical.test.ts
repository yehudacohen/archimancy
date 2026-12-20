// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import {
  app,
  applicationGraphFor,
  Database,
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
  TransactionalDatabase,
} from '../../archimancy/src/index.js';
import { expect, it } from 'vitest';
import { applicationImplementationGraphSelection } from '../src/implementation-plan-graph.js';
import { applicationProviderGuaranteesForGraph } from '../src/provider-guarantees.js';

it('projects one exact selected dependency identity to multiple provider consumers', () => {
  const application = app('shared-provider-dependency');
  const sourceContract = (value: unknown): value is { kind: 'shared-source' } =>
    Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'shared-source');
  const consumerContract = (value: unknown): value is { kind: 'source-consumer' } =>
    Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'source-consumer');
  const Source = defineApplicationProvider({ interface: 'SharedSource', version: 'v1', accepts: sourceContract });
  const First = defineApplicationProvider({ interface: 'FirstConsumer', version: 'v1', accepts: consumerContract });
  const Second = defineApplicationProvider({ interface: 'SecondConsumer', version: 'v1', accepts: consumerContract });
  const source = defineApplicationCapabilityImplementation(Source, {
    provider: { package: '@example/source', export: 'create', version: '1' },
    runtimeAdapter: '@example/source/runtime', readiness: 'source.ready.v1',
    lifecycle: 'external', migration: 'source.migration.v1', maturity: 'external',
    value: { kind: 'shared-source' as const },
  });
  const consumer = (token: typeof First | typeof Second) => defineApplicationCapabilityImplementation(token, {
    provider: { package: '@example/consumer', export: 'create', version: '1' },
    runtimeAdapter: '@example/consumer/runtime', readiness: 'consumer.ready.v1',
    lifecycle: 'external', migration: 'consumer.migration.v1', maturity: 'external',
    dependencies: [{ slot: 'source', requirement: Source, operations: [], input: source }],
    value: { kind: 'source-consumer' as const },
  });
  const first = consumer(First);
  const second = consumer(Second);
  application.profile('shared', profile => {
    profile.provide(Source, source);
    profile.provide(First, first);
    profile.provide(Second, second);
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored graph.');
  const selected = applicationImplementationGraphSelection(graph, application.implementationPlan('shared')).graph;
  const providers = selected.nodes.filter(node => node.kind === 'provider');
  const authority = providers.find(node => node.interface === 'SharedSource');
  const consumers = providers.filter(node => node.interface === 'FirstConsumer' || node.interface === 'SecondConsumer');
  const authorityId = (authority?.config?.assemblyBinding as { implementationId?: string } | undefined)?.implementationId;
  expect(authorityId).toBeTruthy();
  expect(consumers).toHaveLength(2);
  for (const entry of consumers) {
    expect(entry.config?.assemblyDependencies).toEqual([expect.objectContaining({
      slot: 'source', interface: 'SharedSource@v1', implementationId: authorityId,
    })]);
  }
});

interface PrivateReader {
  readonly kind: 'remote-reader';
  read(): Promise<string>;
}

it('qualifies only the exact selected managed private constructor on Kubernetes', () => {
  const application = app('private-reader-guarantee', { namespace: 'reader-system' });
  const Primary = TransactionalDatabase.named('primary');
  const isReader = (candidate: unknown): candidate is PrivateReader => Boolean(
    candidate && typeof candidate === 'object'
    && typeof Reflect.get(candidate, 'read') === 'function',
  );
  const Reader = defineApplicationProvider<PrivateReader>({
    interface: 'PrivateReader', version: 'v1', accepts: isReader,
  }).named('remote');
  const reader = (profile: string) => defineApplicationCapabilityImplementation(Reader, {
    provider: { package: '@example/private-reader', export: 'create', version: '1.0.0' },
    configuration: { kind: 'remote-reader', profile },
    runtimeAdapter: '@example/private-reader/runtime',
    readiness: 'private-reader.ready.v1', lifecycle: 'external',
    migration: 'private-reader.migration.v1', maturity: 'beta',
    value: defineApplicationProviderRuntime(Reader, {
      implementation: 'remote-reader', validate: isReader,
      credentials: { token: { secret: {
        apiVersion: 'v1', kind: 'Secret', name: `reader-${profile}`, namespace: 'reader-system',
      }, key: 'token' } },
      postgres: { primary: Primary },
      construct: async () => ({ kind: 'remote-reader' as const, async read() { return 'ready'; } }),
    }),
  });
  for (const profile of ['starter', 'dedicated']) {
    application.profile(profile, builder => {
      builder.provide(Primary, Database.postgres({ name: `reader-${profile}`, namespace: 'reader-system' }));
      builder.provide(Reader, reader(profile));
    });
  }
  application.inject(Reader);
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored graph.');
  const selected = applicationImplementationGraphSelection(graph, application.implementationPlan('starter')).graph;
  const repeated = applicationImplementationGraphSelection(
    selected, application.implementationPlan('starter'),
  ).graph;
  const provider = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'PrivateReader');
  if (provider?.kind !== 'provider') throw new Error('Expected selected reader.');
  if (!provider.config) throw new Error('Expected selected reader configuration.');
  const selectedConfig = provider.config;
  expect(selectedConfig.selectedPrivateRuntime).toMatchObject({
    implementation: 'remote-reader', credentials: [{ secret: { name: 'reader-starter' } }],
    postgres: [{ databaseProviderNodeId: 'provider.transactional-database.v1alpha1.primary' }],
  });
  expect(JSON.stringify(provider)).not.toContain('reader-dedicated');
  const disposition = (candidate: typeof selected, target: 'kubernetes' | 'aws') =>
    applicationProviderGuaranteesForGraph({ graph: candidate, target, profile: 'starter' })
      .find(manifest => manifest.capability.interface === 'PrivateReader')
      ?.guarantees.find(guarantee => guarantee.id === 'runtime-access')?.disposition;
  expect(disposition(selected, 'kubernetes')).toBe('bounded');
  expect(disposition(repeated, 'kubernetes')).toBe('bounded');
  expect(disposition(selected, 'aws')).toBe('unsupported');
  const replace = (config: NonNullable<typeof provider.config>) => ({ ...selected, nodes: selected.nodes.map(node =>
    node.id === provider.id ? { ...provider, config } : node) });
  const { selectedPrivateRuntime: _privateRuntime, ...withoutRuntime } = selectedConfig;
  expect(disposition(replace(withoutRuntime), 'kubernetes')).toBe('unsupported');
  expect(disposition(replace({ ...selectedConfig, assemblyBinding: {
    ...selectedConfig.assemblyBinding as object, profile: 'dedicated',
  } }), 'kubernetes')).toBe('unsupported');
  expect(() => applicationImplementationGraphSelection(replace({ ...selectedConfig, assemblyBinding: {
    ...selectedConfig.assemblyBinding as object, profile: 'dedicated',
  } }), application.implementationPlan('starter'))).toThrow(/lost its exact assembly binding/u);
});

it('rejects selected private constructors whose planned provider operations cannot be hydrated', () => {
  const application = app('private-reader-dependency', { namespace: 'reader-system' });
  const isUpstream = (candidate: unknown): candidate is { kind: 'upstream'; fetch(): Promise<string> } =>
    Boolean(candidate && typeof candidate === 'object'
      && Reflect.get(candidate, 'kind') === 'upstream'
      && typeof Reflect.get(candidate, 'fetch') === 'function');
  const isReader = (candidate: unknown): candidate is PrivateReader => Boolean(
    candidate && typeof candidate === 'object'
    && typeof Reflect.get(candidate, 'read') === 'function',
  );
  const Upstream = defineApplicationProvider({
    interface: 'PrivateUpstream', version: 'v1', accepts: isUpstream,
  }).named('primary');
  const Reader = defineApplicationProvider<PrivateReader>({
    interface: 'PrivateReader', version: 'v1', accepts: isReader,
  }).named('remote');
  const upstream = defineApplicationCapabilityImplementation(Upstream, {
    provider: { package: '@example/upstream', export: 'create', version: '1.0.0' },
    configuration: { kind: 'upstream' }, runtimeAdapter: '@example/upstream/runtime',
    readiness: 'upstream.ready.v1', lifecycle: 'external',
    migration: 'upstream.migration.v1', maturity: 'beta',
    value: { kind: 'upstream' as const, async fetch() { return 'ready'; } },
  });
  const reader = defineApplicationCapabilityImplementation(Reader, {
    provider: { package: '@example/private-reader', export: 'create', version: '1.0.0' },
    configuration: { kind: 'remote-reader' }, runtimeAdapter: '@example/private-reader/runtime',
    readiness: 'private-reader.ready.v1', lifecycle: 'external',
    migration: 'private-reader.migration.v1', maturity: 'beta',
    dependencies: [{
      slot: 'upstream', requirement: Upstream, operations: ['fetch'], input: Upstream,
    }],
    value: defineApplicationProviderRuntime(Reader, {
      implementation: 'remote-reader', validate: isReader,
      construct: async () => ({ kind: 'remote-reader' as const, async read() { return 'ready'; } }),
    }),
  });
  application.profile('starter', profile => {
    profile.provide(Upstream, upstream);
    profile.provide(Reader, reader);
  });
  application.inject(Reader);
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored graph.');
  const plan = application.implementationPlan('starter');
  expect(plan.dependencies).toEqual([expect.objectContaining({ slot: 'upstream', operations: ['fetch'] })]);
  expect(() => applicationImplementationGraphSelection(graph, plan))
    .toThrow(/PROVIDER_PRIVATE_RUNTIME_DEPENDENCY_INVALID.*upstream/u);
});
