// typecast-file-boundary: Generated modules are imported from a fresh test directory after their exact compiler contracts are validated.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  applicationGraphFor,
  Database,
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
  EventLog,
  IdentityProvider,
  privateProviderOperation,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import type { ApplicationProviderNode } from '@archimancy/core';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, test } from 'vitest';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { managedPrivateProviderEffects } from '../src/application-workflows/contracts.js';
import { privateProviderBranchVariable, privateProviderConstructorModuleFile, privateProviderRuntimeVariable, privateProviderValidatorModuleFile } from '../src/application-workflows/provider-private-runtime.js';
import { workflowPrivateProviderResources } from '../src/application-workflows/resources.js';
import { generatedWorkflowPrivateProviderSource, writeWorkflowPrivateProviderModules } from '../src/application-workflows/source.js';

interface UpstreamClient {
  readonly kind: 'upstream';
  fetch(input: string): Promise<string>;
  internal(): string;
}

interface ConsumerClient {
  readonly kind: 'consumer';
  read(input: string): Promise<string>;
}

const acceptsUpstream = (value: unknown): value is UpstreamClient => Boolean(
  value && typeof value === 'object' && Reflect.get(value, 'kind') === 'upstream',
);
const acceptsConsumer = (value: unknown): value is ConsumerClient => Boolean(
  value && typeof value === 'object' && Reflect.get(value, 'kind') === 'consumer',
);

test('selected inline private dependency constructs first and exposes only declared operations', async () => {
  const application = app('private-dependency-runtime', { namespace: 'private-system' });
  const Upstream = defineApplicationProvider<UpstreamClient>({
    interface: 'PrivateUpstreamRuntime', version: 'v1', accepts: acceptsUpstream,
  }).named('primary');
  const Consumer = defineApplicationProvider<ConsumerClient>({
    interface: 'PrivateConsumerRuntime', version: 'v1', accepts: acceptsConsumer,
  }).named('primary');
  const Primary = TransactionalDatabase.named('primary');
  const upstream = defineApplicationCapabilityImplementation(Upstream, {
    provider: { package: '@example/private-upstream', export: 'create', version: '1.0.0' },
    configuration: { kind: 'upstream' }, runtimeAdapter: '@example/private-upstream/runtime',
    readiness: 'upstream.ready.v1', lifecycle: 'external',
    migration: 'upstream.migration.v1', maturity: 'beta',
    value: defineApplicationProviderRuntime(Upstream, {
      implementation: 'upstream', validate: acceptsUpstream,
      credentials: { token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'upstream-token', namespace: 'private-system' }, key: 'token' } },
      construct: async runtime => ({
        kind: 'upstream' as const,
        async fetch(input: string) { return `${runtime.credentials.token}:${input}`; },
        internal() { return 'private'; },
      }),
    }),
  });
  const consumer = defineApplicationCapabilityImplementation(Consumer, {
    provider: { package: '@example/private-consumer', export: 'create', version: '1.0.0' },
    configuration: { kind: 'consumer' }, runtimeAdapter: '@example/private-consumer/runtime',
    readiness: 'consumer.ready.v1', lifecycle: 'external',
    migration: 'consumer.migration.v1', maturity: 'beta',
    value: defineApplicationProviderRuntime(Consumer, {
      implementation: 'consumer', validate: acceptsConsumer,
      providers: { upstream: { input: upstream, operations: ['fetch'] } },
      construct: async runtime => ({
        kind: 'consumer' as const,
        async read(input: string) { return runtime.providers.upstream.fetch(input); },
      }),
    }),
  });
  application.profile('production', profile => {
    profile.provide(Consumer, consumer);
    profile.provide(Primary, Database.postgres({ name: 'private-runtime-db', namespace: 'private-system' }));
    profile.provide(EventLog, EventLog.jetStream({ name: 'private-runtime-events', namespace: 'private-system' }));
    profile.provide(IdentityProvider, IdentityProvider.from(async () => {
      throw new Error('Fixture identity denied');
    }));
  });
  const rows = pgTable('private_runtime_rows', { id: text('id').primaryKey() });
  const database = application.database.bind('primary', {
    provider: application.inject(Primary), schema: { rows },
  });
  application.model(rows, { name: 'PrivateRuntimeRow', database });
  const read = privateProviderOperation<ConsumerClient, [string], Promise<string>>(
    application.inject(Consumer), 'read',
  );
  application.http('private-consumer').post('read', '/read', {
    input: type({ value: 'string' }), output: type({ value: 'string' }),
    __generatedBindings: { read },
  }, async ({ input }) => ({ value: await read(input.value) })).public();
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored graph.');
  const plan = application.implementationPlan('production');
  const selected = applicationImplementationGraphSelection(graph, plan, {
    materializeRuntimeConnections: true,
  }).graph;
  const provider = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'PrivateConsumerRuntime');
  if (provider?.kind !== 'provider') throw new Error('Expected selected consumer provider.');
  captureDiscoveredApplicationProfileAuthority(graph);
  const binding = provider.config?.assemblyBinding as {
    bindingId: string; implementationId: string; profileDigest: string; configurationDigest: string;
  };
  expect(inheritSelectedApplicationAssemblyProfileAuthority(graph, selected, 'production',
    ['production'], [{ providerNodeId: provider.id, ...binding }], plan)).toBe(true);
  const nodes = new Map(selected.nodes.map(node => [node.id, node] as const));
  const effects = managedPrivateProviderEffects(selected, nodes, [{ handler: {
    id: 'task.consumer', providerBindings: [{
      identifier: 'read', provider: { interface: 'PrivateConsumerRuntime', nodeId: provider.id },
      projection: 'binding', privateRuntime: true, operation: { member: 'read' },
    }],
  } }], 'private-system', { id: 'worker.private' });
  if (!effects) throw new Error('Expected private provider effects.');
  const unplanned = applicationImplementationGraphSelection(graph, plan, {
    materializeRuntimeConnections: true,
  }).graph;
  expect(inheritSelectedApplicationAssemblyProfileAuthority(graph, unplanned, 'production',
    ['production'], [{ providerNodeId: provider.id, ...binding }])).toBe(true);
  const unplannedNodes = new Map(unplanned.nodes.map(node => [node.id, node] as const));
  expect(() => managedPrivateProviderEffects(unplanned, unplannedNodes, [{ handler: {
    id: 'task.consumer', providerBindings: [{
      identifier: 'read', provider: { interface: 'PrivateConsumerRuntime', nodeId: provider.id },
      projection: 'binding', privateRuntime: true, operation: { member: 'read' },
    }],
  } }], 'private-system', { id: 'worker.private' }))
    .toThrow(/require the trusted selected implementation plan/u);
  expect(effects.providers.map(entry => entry.branches[0]?.runtime?.implementation))
    .toEqual(['upstream', 'consumer']);
  expect(effects.providers[0]?.providerNodeIds).toEqual([]);
  expect(effects.providers[1]?.dependencies).toEqual([
    expect.objectContaining({ slot: 'upstream', operations: ['fetch'] }),
  ]);
  const resources = workflowPrivateProviderResources({
    privateProviderEffects: effects, worker: { id: 'worker.private' },
  });
  expect(resources.volumes).toEqual(expect.arrayContaining([
    expect.objectContaining({ secret: expect.objectContaining({ secretName: 'upstream-token' }) }),
  ]));

  const { initialization: source } = generatedWorkflowPrivateProviderSource({
    privateProviderEffects: effects, worker: { deployment: { taskSlots: 1 } },
  });
  const [dependency, selectedConsumer] = effects.providers;
  if (!dependency || !selectedConsumer) throw new Error('Expected dependency closure.');
  const names = effects.providers.flatMap(entry => [
    privateProviderBranchVariable(entry.provider.id, 'production', 'construct'),
    privateProviderBranchVariable(entry.provider.id, 'production', 'validate'),
  ]);
  const constructed: string[] = [];
  class UpstreamRuntime implements UpstreamClient {
    readonly kind = 'upstream' as const;
    async fetch(input: string) { return `up:${input}`; }
    internal() { return 'private'; }
  }
  const upstreamRuntime = new UpstreamRuntime();
  const factories = [
    () => async () => { constructed.push('upstream'); return upstreamRuntime; },
    () => acceptsUpstream,
    () => async (runtime: { providers: { upstream: { fetch(input: string): Promise<string> } } }) => {
      constructed.push('consumer');
      expect(Object.keys(runtime.providers.upstream)).toEqual(['fetch']);
      return { kind: 'consumer', async read(input: string) { return runtime.providers.upstream.fetch(input); } };
    },
    () => acceptsConsumer,
  ];
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const run = new AsyncFunction(...names, 'requiredEnv', 'readFile', 'privateProviderReadFile', 'postgres',
    `${source}\nreturn ${privateProviderRuntimeVariable(selectedConsumer.provider.id)};`);
  const instance = await run(...factories, () => 'production', async () => 'runtime-secret', async () => 'runtime-secret', undefined) as ConsumerClient;
  expect(constructed).toEqual(['upstream', 'consumer']);
  expect(await instance.read('item')).toBe('up:item');
  UpstreamRuntime.prototype.fetch = async () => { throw new Error('upstream authority revoked'); };
  await expect(instance.read('item')).rejects.toThrow(/upstream authority revoked/u);
  expect(privateProviderRuntimeVariable(dependency.provider.id)).not.toBe(privateProviderRuntimeVariable(selectedConsumer.provider.id));

  const directory = await mkdtemp(join(tmpdir(), 'archimancy-private-dependency-'));
  try {
    await writeWorkflowPrivateProviderModules(directory, { privateProviderEffects: effects });
    const emitted = await Promise.all(effects.providers.flatMap(entry => [
      privateProviderConstructorModuleFile(entry.provider.id, 'production'),
      privateProviderValidatorModuleFile(entry.provider.id, 'production'),
    ]).map(async (file) => {
      // static-import-exception: the compiler emits this module into a fresh test directory.
      return import(`${pathToFileURL(join(directory, file)).href}?test=${Date.now()}`);
    }));
    const actualFactories = emitted.map((module, index) => index % 2 === 0
      ? (module as { createConstructor(): unknown }).createConstructor
      : (module as { createValidator(): unknown }).createValidator);
    const actual = await run(...actualFactories, () => 'production', async () => 'runtime-secret', async () => 'runtime-secret', undefined) as ConsumerClient;
    expect(await actual.read('item')).toBe('runtime-secret:item');
    const artifacts = await emitGeneratedApplicationHttpServers({
      graph: selected,
      outDir: join(directory, 'http'),
      entrypoint: new URL('./selected-private-provider-dependencies.vertical.test.ts', import.meta.url).pathname,
      executionTarget: 'local',
    });
    expect(artifacts).toHaveLength(1);
    const httpSource = await readFile(join(directory, 'http', 'private-consumer', 'http.generated.ts'), 'utf8');
    expect(httpSource).toContain('privateProviderOperationReference(');
    expect(httpSource).not.toContain('upstream-token');
    expect(httpSource).not.toContain('runtime-secret');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('one explicitly shared private implementation is constructed once for two consumers', () => {
  const application = app('shared-private-dependency', { namespace: 'private-system' });
  const Upstream = defineApplicationProvider<UpstreamClient>({
    interface: 'SharedPrivateUpstream', version: 'v1', accepts: acceptsUpstream,
  }).named('primary');
  const Consumer = defineApplicationProvider<ConsumerClient>({
    interface: 'SharedPrivateConsumer', version: 'v1', accepts: acceptsConsumer,
  }).named('primary');
  const upstream = defineApplicationCapabilityImplementation(Upstream, {
    provider: { package: '@example/shared-upstream', export: 'create', version: '1.0.0' },
    configuration: { kind: 'upstream' }, runtimeAdapter: '@example/shared-upstream/runtime',
    readiness: 'upstream.ready.v1', lifecycle: 'external',
    migration: 'upstream.migration.v1', maturity: 'beta',
    value: defineApplicationProviderRuntime(Upstream, {
      implementation: 'upstream', validate: acceptsUpstream,
      construct: async () => ({
        kind: 'upstream' as const,
        async fetch(input: string) { return input; },
        internal() { return 'private'; },
      }),
    }),
  });
  const consumer = defineApplicationCapabilityImplementation(Consumer, {
    provider: { package: '@example/shared-consumer', export: 'create', version: '1.0.0' },
    configuration: { kind: 'consumer' }, runtimeAdapter: '@example/shared-consumer/runtime',
    readiness: 'consumer.ready.v1', lifecycle: 'external',
    migration: 'consumer.migration.v1', maturity: 'beta',
    value: defineApplicationProviderRuntime(Consumer, {
      implementation: 'consumer', validate: acceptsConsumer,
      providers: { upstream: { input: upstream, operations: ['fetch'] } },
      construct: async runtime => ({
        kind: 'consumer' as const,
        async read(input: string) { return runtime.providers.upstream.fetch(input); },
      }),
    }),
  });
  application.profile('production', profile => {
    profile.provide(Upstream, upstream);
    profile.provide(Consumer, consumer);
  });
  application.inject(Upstream);
  application.inject(Consumer);
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored graph.');
  const plan = application.implementationPlan('production');
  const selected = applicationImplementationGraphSelection(graph, plan).graph;
  captureDiscoveredApplicationProfileAuthority(graph);
  const providers = selected.nodes.filter((node): node is ApplicationProviderNode => node.kind === 'provider'
    && ['SharedPrivateUpstream', 'SharedPrivateConsumer'].includes(node.interface));
  const authorities = providers.map((provider) => {
    const binding = provider.config?.assemblyBinding as {
      bindingId: string; implementationId: string; profileDigest: string; configurationDigest: string;
    };
    return { providerNodeId: provider.id, ...binding };
  });
  expect(inheritSelectedApplicationAssemblyProfileAuthority(graph, selected, 'production',
    ['production'], authorities, plan)).toBe(true);
  const nodes = new Map(selected.nodes.map(node => [node.id, node] as const));
  const tasks = providers.map(provider => ({ handler: { id: `task.${provider.id}`, providerBindings: [{
    identifier: 'private', provider: { interface: provider.interface, nodeId: provider.id },
    projection: 'binding' as const, privateRuntime: true as const,
  }] } }));
  const effects = managedPrivateProviderEffects(selected, nodes, tasks, 'private-system', { id: 'worker.shared' });
  if (!effects) throw new Error('Expected shared private provider effects.');
  expect(effects.providers).toHaveLength(2);
  const edge = plan.dependencies.find(({ slot }) => slot === 'upstream');
  expect(effects.providers.map(({ implementationId }) => implementationId))
    .toEqual([edge?.dependency, edge?.consumer]);
  const { initialization: source } = generatedWorkflowPrivateProviderSource({
    privateProviderEffects: effects, worker: { deployment: { taskSlots: 1 } },
  });
  expect(source.match(/= await \(async \(\) => \{/gu)).toHaveLength(2);
});
