// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import {
  app,
  config,
  applicationGraphFor,
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
  WorkflowEngine,
} from '@archimancy/archimancy';
import type { ApplicationProviderNode } from '@archimancy/core';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { type } from 'arktype';
import { expect, test } from 'vitest';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority, materializeSelectedApplicationInstallationGraph, selectedApplicationAssemblyProviderAuthorities, selectedApplicationAssemblyProviderAuthority, selectedApplicationAssemblyProviderProfileAuthority, selectedApplicationAssemblyProviderRuntimeSelection, selectedApplicationImplementationPlanAuthority } from '../src/application-profile-authority.js';
import { managedPrivateProviderEffects, workflowContract } from '../src/application-workflows/contracts.js';
import { materializeApplicationInstallationValue } from '../src/application-deployment-graph.js';
import { workflowPrivateProviderResources, workflowResources } from '../src/application-workflows/resources.js';
import { generatedWorkflowPrivateProviderRuntime } from '../src/application-workflows/source.js';

interface PrivateCallable {
  readonly kind: 'private-callable';
  invoke(input: string): Promise<string>;
}

const isPrivateCallable = (value: unknown): value is PrivateCallable => Boolean(
  value && typeof value === 'object' && Reflect.get(value, 'kind') === 'private-callable',
);

test('selected assembly binding projects only its private constructor into a managed worker', async () => {
  const application = app('selected-private-provider', { namespace: 'private-system' });
  const Private = defineApplicationProvider<PrivateCallable>({
    interface: 'PrivateSelectedCallable', version: 'v1', accepts: isPrivateCallable,
  }).named('primary');
  const implementation = (variant: string) => {
    const policy = { kind: 'private-callable', policy: { name: variant } };
    return defineApplicationCapabilityImplementation(Private, {
      provider: { package: '@example/private-callable', export: 'create', version: '1.0.0' },
      configuration: policy, runtimeAdapter: '@example/private-callable/runtime',
      readiness: 'private-callable.ready.v1', lifecycle: 'external',
      migration: 'private-callable.migration.v1', evidence: ['private-callable.conformance'], maturity: 'beta',
      value: defineApplicationProviderRuntime(Private, {
        implementation: 'private-callable', validate: isPrivateCallable,
        parameters: policy,
        credentials: {
          accessToken: { secret: { apiVersion: 'v1', kind: 'Secret', name: `private-${variant}`, namespace: 'private-system' }, key: 'token' },
        },
        construct: async runtime => ({ kind: 'private-callable' as const, async invoke(input: string) {
          return `${runtime.credentials.accessToken}:${input}`;
        } }),
      }),
    });
  };
  application.profile('development', profile => profile.provide(Private, implementation('development')));
  application.profile('production', profile => profile.provide(Private, implementation('production')));
  application.inject(Private);
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({
    provision: false,
    namespace: 'private-system',
    hostPort: 'hatchet:7070',
    apiUrl: 'http://hatchet:8080',
    workerTokenSecret: {
      apiVersion: 'v1', kind: 'Secret', name: 'hatchet-worker', namespace: 'private-system',
    },
  }));
  application.workflow('selected-private-provider.invoke.v1', {
    input: type({ value: 'string' }), output: type({ value: 'string' }),
  }, {
    retries: 1,
    worker: { group: 'private', replicas: 1, taskSlots: 1 },
  }, async input => input);
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored graph.');
  const sourceWorker = graph.nodes.find(node => node.kind === 'workflowWorker');
  if (sourceWorker?.kind !== 'workflowWorker') throw new Error('Expected source workflow worker.');
  const sourceContract = workflowContract(graph, sourceWorker);
  const plan = application.implementationPlan('production');
  const selected = applicationImplementationGraphSelection(graph, plan).graph;
  const provider = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'PrivateSelectedCallable');
  if (provider?.kind !== 'provider') throw new Error('Expected selected private provider.');
  expect(provider.config?.assemblyProfile).toBeUndefined();
  captureDiscoveredApplicationProfileAuthority(graph);
  const binding = provider.config?.assemblyBinding as {
    bindingId: string; implementationId: string; profileDigest: string; configurationDigest: string;
  };
  expect(inheritSelectedApplicationAssemblyProfileAuthority(graph, selected, 'production',
    ['development', 'production'], [{ providerNodeId: provider.id, ...binding }], plan)).toBe(true);
  expect(selectedApplicationImplementationPlanAuthority(selected)?.profile.id).toBe('production');
  expect(selectedApplicationAssemblyProviderAuthorities(selected, [provider.id])).toEqual([selectedApplicationAssemblyProviderAuthority(selected, provider.id)]);
  expect(selectedApplicationImplementationPlanAuthority({ ...selected })).toBeUndefined();
  const runtimeSelection = selectedApplicationAssemblyProviderRuntimeSelection(selected, provider.id, binding);
  if (!runtimeSelection) throw new Error('Expected selected private provider runtime facts.');
  expect(runtimeSelection.matchesBinding).toBe(true);
  expect(runtimeSelection.profile).toEqual(selectedApplicationAssemblyProviderProfileAuthority(selected, provider.id));
  expect(runtimeSelection.binding).toBe(selectedApplicationAssemblyProviderAuthority(selected, provider.id));
  expect(runtimeSelection.plan).toBe(selectedApplicationImplementationPlanAuthority(selected));
  expect(selectedApplicationAssemblyProviderRuntimeSelection(selected, provider.id, {
    ...binding, configurationDigest: `sha256:${'b'.repeat(64)}`,
  })?.matchesBinding).toBe(false);
  expect(Object.isFrozen(runtimeSelection)).toBe(true);
  expect(selectedApplicationAssemblyProviderRuntimeSelection({ ...selected }, provider.id, binding)).toBeUndefined();
  const tasks = [{ handler: { id: 'task.private', providerBindings: [{
    identifier: 'invoke', provider: { interface: 'PrivateSelectedCallable', nodeId: provider.id },
    projection: 'binding' as const, privateRuntime: true as const, operation: { member: 'invoke' },
  }] } }];
  const nodes = new Map(selected.nodes.map(node => [node.id, node] as const));
  expect(() => managedPrivateProviderEffects(
    { ...selected }, nodes, tasks, 'private-system', { id: 'worker.private' },
  )).toThrow(/no trusted selected assembly-profile branch/);
  const effects = managedPrivateProviderEffects(
    selected,
    nodes,
    tasks,
    'private-system', { id: 'worker.private' },
  );
  if (!effects) throw new Error('Expected selected private provider effects.');
  expect(effects?.providers).toEqual([
    expect.objectContaining({ selectedBy: 'deployment.profile', branches: [
      expect.objectContaining({ variant: 'production', runtime: expect.objectContaining({
        parameters: { kind: 'private-callable', policy: { name: 'production' } },
        credentials: [expect.objectContaining({ secret: expect.objectContaining({ name: 'private-production' }) })],
      }) }),
    ] }),
  ]);
  expect(effects.providers[0]?.assemblyProfile).toEqual({
    application: plan.application, name: 'production', digest: plan.profile.digest,
    implementationId: binding.implementationId,
  });
  expect(Object.isFrozen(effects.providers[0]?.assemblyProfile)).toBe(true);
  const source = generatedWorkflowPrivateProviderRuntime({
    privateProviderEffects: effects, worker: { deployment: { taskSlots: 1 } },
  });
  expect(source).toContain('assemblyProfile: Object.freeze(');
  expect(source).toContain('case "production"');
  expect(source).toContain('parameters: Object.freeze({"kind":"private-callable","policy":{"name":"production"}})');
  expect(source).not.toContain('case "development"');
  expect(source).not.toContain('"name":"development"');
  expect(JSON.stringify(effects)).not.toContain('private-development');
  const resources = workflowPrivateProviderResources({
    privateProviderEffects: effects, worker: { id: 'worker.private' },
  });
  expect(resources.environment).toEqual([{ name: 'ARCHIMANCY_PROFILE_VARIANT', value: 'production' }]);
  expect(resources.volumes).toEqual(expect.arrayContaining([
    expect.objectContaining({ secret: expect.objectContaining({ secretName: 'private-production' }) }),
  ]));
  expect(JSON.stringify(resources)).not.toContain('private-development');
  const baseContract = { ...sourceContract, graph: selected };
  const selectedCallableProvider = {
    ...provider,
    config: {
      ...provider.config,
      profile: { selectedBy: 'schema.spec.profile' },
      callableRuntime: {
        kind: 'profileSelection',
        selector: 'schema.spec.profile',
        cases: {
          development: {
            kind: 'runtime', runtime: { env: { PRIVATE_PROVIDER_VARIANT: 'development' } },
          },
          production: {
            kind: 'runtime', runtime: { env: { PRIVATE_PROVIDER_VARIANT: 'production' } },
          },
        },
        default: {
          kind: 'runtime', runtime: { env: { PRIVATE_PROVIDER_VARIANT: 'development' } },
        },
      },
    },
  } satisfies ApplicationProviderNode;
  const contract = {
    ...baseContract,
    callableProviders: [selectedCallableProvider],
    privateProviderEffects: effects,
    providerConfig: {
      ...baseContract.providerConfig,
      profile: { selector: 'schema.spec.profile' },
    },
  };
  const deployment = workflowResources(
    contract,
    'selected-private-worker',
    'example.test/worker:1',
    'sha256:1',
    false,
  ).find(resource => resource.kind === 'Deployment') as unknown as {
    spec: { template: { spec: {
      initContainers: Array<{ env: unknown[] }>;
      containers: Array<{ env: Array<{ name: string; value?: string }> }>;
    } } };
  };
  expect(deployment.spec.template.spec.initContainers[0]?.env).toContainEqual({
    name: 'ARCHIMANCY_PROFILE_VARIANT', value: 'production',
  });
  expect(deployment.spec.template.spec.containers[0]?.env.filter(
    ({ name }) => name === 'ARCHIMANCY_PROFILE_VARIANT',
  )).toEqual([{ name: 'ARCHIMANCY_PROFILE_VARIANT', value: 'production' }]);
  expect(deployment.spec.template.spec.containers[0]?.env).toContainEqual({
    name: 'PRIVATE_PROVIDER_VARIANT', value: 'production',
  });
  expect(() => workflowResources({
    ...contract,
    privateProviderEffects: {
      providers: effects.providers.map(candidate => ({
        ...candidate,
        branches: candidate.branches.map(branch => ({ ...branch, variant: 'development' })),
      })),
    },
  }, 'wrong-selected-private-worker', 'example.test/worker:1', 'sha256:1', false))
    .toThrow(/does not match trusted selected profile production/u);
  expect(() => workflowResources({
    ...contract,
    callableProviders: [
      {
        ...selectedCallableProvider,
        config: {
          ...selectedCallableProvider.config,
          profile: { selectedBy: 'schema.spec.channel' },
        },
      },
    ],
  }, 'incompatible-selector-worker', 'example.test/worker:1', 'sha256:1', false))
    .toThrow(/callable provider selector \$\{schema\.spec\.channel\} is incompatible/u);
  expect(() => workflowResources({
    ...contract,
    providerConfig: {
      ...contract.providerConfig,
      profile: { selector: `\${schema.spec.channel}` },
    },
  }, 'incompatible-engine-selector-worker', 'example.test/worker:1', 'sha256:1', false))
    .toThrow(/WorkflowEngine selector \$\{schema\.spec\.channel\} is incompatible/u);
  const installed = await materializeSelectedApplicationInstallationGraph(selected, {
    profile: 'production', name: 'selected-private-provider',
  });
  const installedNodes = new Map(installed.nodes.map(node => [node.id, node] as const));
  expect(managedPrivateProviderEffects(
    installed, installedNodes, tasks, 'private-system', { id: 'worker.private' },
  )?.providers).toEqual(effects.providers);
  expect(selectedApplicationImplementationPlanAuthority(installed)).toEqual(plan);
  expect(() => managedPrivateProviderEffects(
    { ...installed }, installedNodes, tasks, 'private-system', { id: 'worker.private' },
  )).toThrow(/no trusted selected assembly-profile branch/u);
  const changedNodes = new Map(nodes);
  changedNodes.set(provider.id, { ...provider, config: { ...provider.config, assemblyBinding: {
    ...binding,
    get configurationDigest() {
      Object.assign(selected, { metadata: { ...selected.metadata, name: 'neutral-changed-graph' } });
      return binding.configurationDigest;
    },
  } } });
  expect(() => managedPrivateProviderEffects(
    selected, changedNodes, tasks, 'private-system', { id: 'worker.private' },
  )).toThrow(/no trusted selected assembly-profile branch/u);
  expect(selectedApplicationAssemblyProviderRuntimeSelection(selected, provider.id, binding)).toBeUndefined();
});


test('preserves opaque selected private constructor strings through installation materialization', async () => {
  const application = app('neutral-opaque-private-runtime', { namespace: 'neutral-system' });
  const Private = defineApplicationProvider<PrivateCallable>({
    interface: 'OpaquePrivateCallable', version: 'v1', accepts: isPrivateCallable,
  }).named('primary');
  const value = defineApplicationProviderRuntime(Private, {
    implementation: 'opaque-private-callable', validate: isPrivateCallable,
    configuration: { issuer: config.env('NEUTRAL_OPAQUE_ISSUER') },
    construct: async () => ({ kind: 'private-callable' as const, async invoke(input: string) {
      // This is ordinary JavaScript string content, not a KRO expression.
      return '${schema.spec.name}:' + input;
    } }),
  });
  const implementation = defineApplicationCapabilityImplementation(Private, {
    provider: { package: '@example/opaque-private-callable', export: 'create', version: '1.0.0' },
    configuration: { kind: 'opaque-private-callable' }, runtimeAdapter: '@example/opaque-private-callable/runtime',
    readiness: 'opaque.ready.v1', lifecycle: 'external', migration: 'opaque.migration.v1',
    evidence: ['opaque.conformance'], maturity: 'beta', value,
  });
  application.profile('local', profile => profile.provide(Private, implementation));
  application.inject(Private);
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw Error('NEUTRAL_AUTHORED_GRAPH_REQUIRED');
  const plan = application.implementationPlan('local');
  expect(JSON.stringify(plan)).toContain('${schema.spec.name}');
  const selected = applicationImplementationGraphSelection(authored, plan).graph;
  const provider = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'OpaquePrivateCallable');
  if (provider?.kind !== 'provider') throw Error('NEUTRAL_SELECTED_PROVIDER_REQUIRED');
  const binding = provider.config?.assemblyBinding;
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) throw Error('NEUTRAL_BINDING_REQUIRED');
  captureDiscoveredApplicationProfileAuthority(authored);
  const authority = {
    providerNodeId: provider.id, bindingId: String(Reflect.get(binding, 'bindingId')),
    implementationId: String(Reflect.get(binding, 'implementationId')), profileDigest: String(Reflect.get(binding, 'profileDigest')),
    configurationDigest: String(Reflect.get(binding, 'configurationDigest')),
  };
  expect(inheritSelectedApplicationAssemblyProfileAuthority(authored, selected, 'local', ['local'], [authority], plan)).toBe(true);
  const runtime = provider.config?.selectedPrivateRuntime;
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) throw Error('NEUTRAL_PRIVATE_RUNTIME_REQUIRED');
  const tampered = { ...selected, nodes: selected.nodes.map(node => node === provider
    ? { ...node, config: { ...node.config, selectedPrivateRuntime: { ...runtime, implementation: 'changed' } } } : node) };
  expect(inheritSelectedApplicationAssemblyProfileAuthority(authored, tampered, 'local', ['local'], [authority], plan)).toBe(true);
  // Origin inheritance is separate from the strict executable-runtime read.
  expect(() => selectedApplicationAssemblyProviderProfileAuthority(tampered, provider.id)).toThrow(/private runtime/);
  const mixed = await materializeApplicationInstallationValue({ name: '${schema.spec.name}', runtime }, { name: 'neutral-installed' });
  expect(mixed.name).toBe('neutral-installed'); expect(mixed.runtime).toEqual(runtime); expect(mixed.runtime).not.toBe(runtime);
  const original = selectedApplicationAssemblyProviderProfileAuthority(selected, provider.id);
  expect(original).toBeDefined();
  const installed = await materializeSelectedApplicationInstallationGraph(selected, { profile: 'local', name: 'neutral-installed' });
  expect(selectedApplicationAssemblyProviderProfileAuthority(installed, provider.id)).toEqual(original);
  expect(selectedApplicationImplementationPlanAuthority(installed)).toEqual(plan);
  expect(selectedApplicationAssemblyProviderProfileAuthority({ ...installed }, provider.id)).toBeUndefined();
});
