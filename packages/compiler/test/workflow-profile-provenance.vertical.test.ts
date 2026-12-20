// typecast-file-boundary: adversarial fixtures deliberately cross untrusted graph shapes into typed entrypoints.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as archimancySurface from '@archimancy/archimancy';
import * as coreSurface from '@archimancy/core';
import type { ApplicationGraph, ApplicationGraphNode } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import * as compilerSurface from '../src/index.js';
import { managedModelContract } from '../src/application-managed-models/index.js';
import { streamProcessorWorkflowContract } from '../src/application-reactive/index.js';
import { applicationHatchetScheduleBindings } from '../src/application-schedule-hatchet.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';
import { recordApplicationWorkflowEngine } from '../../archimancy/src/application-workflow-registration.js';
import { captureApplicationProfileProviderAuthority, grantApplicationProfileAuthority, inheritApplicationProfileAuthority as inheritOwnerProfileAuthority, validateApplicationProfileProviderAuthority as validateOwnerProfileAuthority } from '../../archimancy/src/application-profile-authority-registry.js';
import { inheritApplicationProfileAuthority, validateApplicationProfileProviderAuthority } from '../src/application-profile-authority.js';

const variants = ['starter', 'external'] as const;

describe('central WorkflowEngine profile provenance campaign', () => {
  it('continues the coherent identity mutation across every credential entrypoint', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-c247-profile-authority-'));
    try {
      const entrypoint = join(directory, 'application.ts');
      // The Agentic pack now selects Rivet workflows, which carry no credentials, so the campaign declares an
      // exhaustive Hatchet profile itself: every branch has the token credentials this campaign attacks.
      await writeFile(entrypoint, `
import { app, WorkflowEngine, workflow } from '@archimancy/archimancy';
import { AgenticExternal } from '@archimancy/start-agentic';
import { type } from 'arktype';
const application = app('c247-authority', {
  spec: type({
    name: 'string',
    profile: "'starter' | 'developer' | 'dedicated' | 'external'",
    'providers?': type({
      'workflows?': type({ hostPort: 'string', apiUrl: 'string', tokenSecretName: 'string', 'tokenKey?': 'string' }),
    }),
  }),
  status: type({ ready: 'boolean' }),
});
const profileContext = { application: 'c247-authority', namespace: 'c247-authority-system' };
const hatchet = (mode: 'stack' | 'ha', replicas: number) => () => WorkflowEngine.hatchet({
  name: 'c247-authority-workflows',
  namespace: profileContext.namespace,
  provision: true,
  mode,
  apiUrl: 'http://hatchet-api.c247-authority-system.svc:8080',
  tokenKey: 'HATCHET_CLIENT_TOKEN',
  worker: { replicas, scaling: { mode: 'fixed' } },
});
const ApplicationWorkflows = WorkflowEngine.named('primary');
const deployment = application.profile(application.installation.spec, 'profile', {
  variants: ['starter', 'developer', 'dedicated', 'external'] as const,
});
deployment
  .provide(ApplicationWorkflows)
  .starter(hatchet('stack', 1))
  .developer(hatchet('stack', 1))
  .dedicated(hatchet('ha', 2))
  .external(spec => AgenticExternal.workflows(spec.providers.workflows, profileContext))
  .exhaustive();
application.provide(WorkflowEngine, application.inject(ApplicationWorkflows));
const Run = workflow('c247.authority.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) });
application.workflow(Run, {}, async () => ({ done: true }));
export { application };
`);
      const discovered = await discoverApplicationGraph(entrypoint, 'application');
      expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
      if (!discovered.ok) return;
      const sourceGraph = discovered.value;
      const profileProvider = sourceGraph.nodes.find(
        (node): node is Extract<ApplicationGraphNode, { readonly kind: 'provider' }> =>
          node.kind === 'provider' && node.id === 'provider.workflow-engine.v1alpha1.primary',
      );
      const workflowProvider = sourceGraph.nodes.find(
        (node): node is Extract<ApplicationGraphNode, { readonly kind: 'provider' }> =>
          node.kind === 'provider' && node.id === 'provider.workflow-engine',
      );
      const worker = sourceGraph.nodes.find((node) => node.kind === 'workflowWorker');
      const workflow = sourceGraph.nodes.find((node) => node.kind === 'workflow');
      if (!profileProvider || !workflowProvider || worker?.kind !== 'workflowWorker' || workflow?.kind !== 'workflow') {
        throw new Error('Aggregate campaign fixture is missing WorkflowEngine profile, provider, or worker.');
      }
      const profile = profileProvider.config?.profile as Record<string, unknown>;
      const descriptor = profile.descriptor as Record<string, unknown>;
      const coherentMutation = (graph: ApplicationGraph): ApplicationGraph => ({
        ...graph,
        nodes: graph.nodes.map((node) => {
          if (node.id === profileProvider.id && node.kind === 'provider') {
            const mutatedProfile = structuredClone(profile) as Record<string, unknown>;
            const mutatedDescriptor = {
              ...descriptor,
              discriminator: 'other',
              id: `profile:${String(descriptor.application)}:other`,
            };
            mutatedProfile.descriptor = mutatedDescriptor;
            mutatedProfile.profileId = mutatedDescriptor.id;
            mutatedProfile.selectedBy = 'schema.spec.other';
            return { ...node, config: { ...node.config, profile: mutatedProfile } };
          }
          if (node.id === workflowProvider.id && node.kind === 'provider') {
            return { ...node, config: replaceProfileSelector(node.config ?? {}) };
          }
          return node;
        }),
      });
      const attacks = [
        ['c242-coherent-selector', coherentMutation],
        ['authority-replacement', (graph: ApplicationGraph) => authorityMutation(coherentMutation(graph), 'replacement')],
        ['authority-clone', (graph: ApplicationGraph) => authorityMutation(coherentMutation(graph), 'clone')],
        ['authority-alias', (graph: ApplicationGraph) => authorityMutation(coherentMutation(graph), 'alias')],
        ['post-capture-mutation', (graph: ApplicationGraph) => authorityMutation(coherentMutation(graph), 'post-capture')],
        ['authority-omitted', (graph: ApplicationGraph) => authorityMutation(coherentMutation(graph), 'omitted')],
        ['authority-forged', (graph: ApplicationGraph) => authorityMutation(coherentMutation(graph), 'forged')],
        ['authority-duplicate', (graph: ApplicationGraph) => authorityMutation(coherentMutation(graph), 'duplicate')],
        ['authority-reorder', (graph: ApplicationGraph) => authorityMutation(coherentMutation(graph), 'reorder')],
        ['authority-overwrite', (graph: ApplicationGraph) => authorityMutation(coherentMutation(graph), 'overwrite')],
        ['forged-resolver-carrier', (graph: ApplicationGraph) => forgedCarrier(coherentMutation(graph))],
        ['reflected-property-copy', (graph: ApplicationGraph) => copiedCarrier(graph, coherentMutation(graph))],
      ] as const;
      const campaign: { readonly attack: string; readonly entrypoint: string; readonly result: 'failed' | 'accepted' }[] = [];
      for (const [attack, mutate] of attacks) {
        const mutated = mutate(sourceGraph);
        expect(inheritApplicationProfileAuthority(sourceGraph, mutated)).toBe(true);
        const mutatedProfileProvider = mutated.nodes.find(
          (node): node is Extract<ApplicationGraphNode, { readonly kind: 'provider' }> =>
            node.kind === 'provider' && node.id === profileProvider.id,
        );
        if (!mutatedProfileProvider) throw new Error('Aggregate campaign mutation lost its profile provider.');
        const managedModelGraph = withManagedModel(mutated, workflow.id);
        const reactiveGraph = withStreamProcessor(mutated, workflow.id);
        const scheduleGraph = withSchedule(mutated);
        inheritApplicationProfileAuthority(mutated, managedModelGraph);
        inheritApplicationProfileAuthority(mutated, reactiveGraph);
        inheritApplicationProfileAuthority(mutated, scheduleGraph);
        const managedProvider = managedModelGraph.nodes.find((node) => node.id === 'provider.c247-runtime');
        const managedModels = managedModelGraph.nodes.filter((node) => node.kind === 'model' && node.managed && node.runtime);
        const streamProcessor = reactiveGraph.nodes.find((node) => node.id === 'processor.c247-events');
        if (managedProvider?.kind !== 'provider' || streamProcessor?.kind !== 'streamProcessor') throw new Error('Aggregate campaign fixture lost its sibling consumers.');
        const cases: readonly [string, () => Promise<unknown> | unknown][] = [
          ['workflow', () => workflowContract(mutated, worker)],
          ['managed-model', () => managedModelContract(managedModelGraph, managedProvider as never, managedModels as never)],
          ['reactive', () => streamProcessorWorkflowContract(reactiveGraph, streamProcessor, 'c247-authority-system')],
          ['schedule', () => applicationHatchetScheduleBindings(scheduleGraph)],
          ['registration', () => recordMutatedRegistration(mutatedProfileProvider, profile)],
        ];
        for (const [entrypointName, run] of cases) {
          try {
            await run();
            campaign.push({ attack, entrypoint: entrypointName, result: 'accepted' });
          } catch {
            campaign.push({ attack, entrypoint: entrypointName, result: 'failed' });
          }
        }
      }
      expect(campaign).toHaveLength(attacks.length * 5);
      expect(campaign.every(({ result }) => result === 'failed')).toBe(true);

      const unboundForged = forgedCarrier(coherentMutation(sourceGraph));
      const unboundProfileProvider = unboundForged.nodes.find(
        (node): node is Extract<ApplicationGraphNode, { readonly kind: 'provider' }> =>
          node.kind === 'provider' && node.id === profileProvider.id,
      );
      if (!unboundProfileProvider) throw new Error('Forged carrier fixture lost its profile provider.');
      const unboundManaged = withManagedModel(unboundForged, workflow.id);
      const unboundReactive = withStreamProcessor(unboundForged, workflow.id);
      const unboundSchedule = withSchedule(unboundForged);
      const unboundManagedProvider = unboundManaged.nodes.find((node) => node.id === 'provider.c247-runtime');
      const unboundManagedModels = unboundManaged.nodes.filter((node) => node.kind === 'model' && node.managed && node.runtime);
      const unboundProcessor = unboundReactive.nodes.find((node) => node.id === 'processor.c247-events');
      if (unboundManagedProvider?.kind !== 'provider' || unboundProcessor?.kind !== 'streamProcessor') throw new Error('Forged carrier fixture lost a sibling consumer.');
      const injectedCarrierResults: string[] = [];
      for (const run of [
        () => workflowContract(unboundForged, worker),
        () => managedModelContract(unboundManaged, unboundManagedProvider as never, unboundManagedModels as never),
        () => streamProcessorWorkflowContract(unboundReactive, unboundProcessor, 'c247-authority-system'),
        () => applicationHatchetScheduleBindings(unboundSchedule),
        () => recordMutatedRegistration(unboundProfileProvider, profile),
      ]) {
        try { await run(); injectedCarrierResults.push('accepted'); } catch { injectedCarrierResults.push('failed'); }
      }
      expect(injectedCarrierResults).toEqual(['failed', 'failed', 'failed', 'failed', 'failed']);
      expect(Reflect.ownKeys(sourceGraph)).not.toContain('__archimancy_profile_authority_context__');
      expect(Reflect.ownKeys(sourceGraph).filter((key) => typeof key === 'symbol')).toEqual([]);

      const reconstructed = {
        ...JSON.parse(JSON.stringify(sourceGraph)) as ApplicationGraph,
        metadata: { ...sourceGraph.metadata, namespace: 'c247-authority-system' },
      } as ApplicationGraph;
      const legitimateGraph = JSON.parse(JSON.stringify(reconstructed)) as ApplicationGraph;
      expect(inheritApplicationProfileAuthority(sourceGraph, legitimateGraph)).toBe(true);
      const reconstructedWorker = legitimateGraph.nodes.find((node) => node.kind === 'workflowWorker');
      const reconstructedProfileProvider = legitimateGraph.nodes.find(
        (node): node is Extract<ApplicationGraphNode, { readonly kind: 'provider' }> =>
          node.kind === 'provider' && node.id === profileProvider.id,
      );
      if (reconstructedWorker?.kind !== 'workflowWorker' || !reconstructedProfileProvider) {
        throw new Error('Legitimate authority reconstruction lost required nodes.');
      }
      const legitimateManaged = withManagedModel(legitimateGraph, workflow.id);
      const legitimateReactive = withStreamProcessor(legitimateGraph, workflow.id);
      const legitimateSchedule = withSchedule(legitimateGraph);
      inheritApplicationProfileAuthority(legitimateGraph, legitimateManaged);
      inheritApplicationProfileAuthority(legitimateGraph, legitimateReactive);
      inheritApplicationProfileAuthority(legitimateGraph, legitimateSchedule);
      const legitimateManagedProvider = legitimateManaged.nodes.find((node) => node.id === 'provider.c247-runtime');
      const legitimateManagedModels = legitimateManaged.nodes.filter((node) => node.kind === 'model' && node.managed && node.runtime);
      const legitimateStreamProcessor = legitimateReactive.nodes.find((node) => node.id === 'processor.c247-events');
      if (legitimateManagedProvider?.kind !== 'provider' || legitimateStreamProcessor?.kind !== 'streamProcessor') throw new Error('Legitimate reconstruction lost sibling consumers.');
      const legitimate = [
        () => workflowContract(legitimateGraph, reconstructedWorker),
        () => managedModelContract(legitimateManaged, legitimateManagedProvider as never, legitimateManagedModels as never),
        () => streamProcessorWorkflowContract(legitimateReactive, legitimateStreamProcessor, 'c247-authority-system'),
        () => applicationHatchetScheduleBindings(legitimateSchedule),
        () => recordMutatedRegistration(reconstructedProfileProvider, reconstructedProfileProvider.config?.profile as Record<string, unknown>),
      ];
      const missingContextCases = [
        () => workflowContract(reconstructed, reconstructedWorker),
        () => {
          const graph = withManagedModel(reconstructed, workflow.id);
          const provider = graph.nodes.find((node) => node.id === 'provider.c247-runtime');
          const models = graph.nodes.filter((node) => node.kind === 'model' && node.managed && node.runtime);
          if (provider?.kind !== 'provider') throw new Error('Missing-context managed fixture failed.');
          return managedModelContract(graph, provider as never, models as never);
        },
        () => {
          const graph = withStreamProcessor(reconstructed, workflow.id);
          const processor = graph.nodes.find((node) => node.id === 'processor.c247-events');
          if (processor?.kind !== 'streamProcessor') throw new Error('Missing-context reactive fixture failed.');
          return streamProcessorWorkflowContract(graph, processor, 'c247-authority-system');
        },
        () => applicationHatchetScheduleBindings(withSchedule(reconstructed)),
      ];
      const missingContextResults: string[] = [];
      for (const run of missingContextCases) {
        try { await run(); missingContextResults.push('accepted'); } catch { missingContextResults.push('failed'); }
      }
      expect(missingContextResults).toEqual(['failed', 'failed', 'failed', 'failed']);
      const legitimateResults: string[] = [];
      for (const run of legitimate) {
        try { await run(); legitimateResults.push('accepted'); } catch (error) { legitimateResults.push(error instanceof Error ? error.message : 'failed'); }
      }
      expect(legitimateResults).toEqual(['accepted', 'accepted', 'accepted', 'accepted', 'accepted']);

      expect(coreSurface).not.toHaveProperty('registerApplicationProfileProviderAuthority');
      expect(coreSurface).not.toHaveProperty('applicationProfileAuthorityContextForOwner');
      expect(coreSurface).not.toHaveProperty('captureApplicationProfileProviderAuthority');
      expect(coreSurface).not.toHaveProperty('bindApplicationProfileAuthorityContextToGraph');
      expect(archimancySurface).not.toHaveProperty('captureApplicationProfileProviderAuthority');
      expect(archimancySurface).not.toHaveProperty('inheritApplicationProfileAuthority');
      expect(compilerSurface).not.toHaveProperty('captureDiscoveredApplicationProfileAuthority');
      expect(compilerSurface).not.toHaveProperty('inheritApplicationProfileAuthority');
      expect(compilerSurface).not.toHaveProperty('inheritSelectedApplicationProfileAuthority');
      expect(compilerSurface).not.toHaveProperty('selectedApplicationProfileAuthority');
      expect(Reflect.get(globalThis, Symbol.for('archimancy.profile-provider-authority-registry.v1'))).toBeUndefined();
      const forgedProfile = structuredClone(profile) as Record<string, unknown>;
      forgedProfile.profileId = 'profile:c247-forged';
      expect(validateApplicationProfileProviderAuthority(forgedProfile, sourceGraph, profileProvider.id)).toEqual([
        'Application profile provider selection does not match its application-owned canonical authority.',
      ]);

      const sameNameEntrypoint = join(directory, 'same-name-application.ts');
      await writeFile(sameNameEntrypoint, `
import { app, workflow } from '@archimancy/archimancy';
import { agenticProfilesWith } from '@archimancy/start-agentic';
import { type } from 'arktype';
const application = app('c247-authority', {
  spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
  status: type({ ready: 'boolean' }),
});
application.include(agenticProfilesWith({}));
const Run = workflow('c247.authority.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) });
application.workflow(Run, {}, async () => ({ done: true }));
export { application };
`);
      const sameNameDiscovered = await discoverApplicationGraph(sameNameEntrypoint, 'application');
      expect(sameNameDiscovered.ok, sameNameDiscovered.ok ? undefined : sameNameDiscovered.error.message).toBe(true);
      if (sameNameDiscovered.ok) {
        expect(() => inheritApplicationProfileAuthority(sourceGraph, sameNameDiscovered.value)).toThrow(
          'cannot transfer across application owners',
        );
      }

      const owner = {};
      const staleGraph = {};
      const currentGraph = {};
      const originalAuthority = structuredClone(profile);
      const replacementAuthority = structuredClone(profile) as Record<string, unknown>;
      replacementAuthority.profileId = 'profile:c247-reconfigured';
      captureApplicationProfileProviderAuthority(owner, profileProvider.id, originalAuthority as never);
      grantApplicationProfileAuthority(owner, staleGraph);
      expect(validateOwnerProfileAuthority(originalAuthority, staleGraph, profileProvider.id)).toEqual([]);
      captureApplicationProfileProviderAuthority(owner, profileProvider.id, replacementAuthority as never);
      expect(validateOwnerProfileAuthority(originalAuthority, staleGraph, profileProvider.id)).toEqual([
        'Application profile provider has no application-owned canonical authority.',
      ]);
      grantApplicationProfileAuthority(owner, currentGraph);
      expect(validateOwnerProfileAuthority(replacementAuthority, currentGraph, profileProvider.id)).toEqual([]);

      const otherOwner = {};
      const otherGraph = {};
      captureApplicationProfileProviderAuthority(otherOwner, profileProvider.id, originalAuthority as never);
      grantApplicationProfileAuthority(otherOwner, otherGraph);
      expect(inheritOwnerProfileAuthority(staleGraph, {})).toBe(false);
      expect(() => inheritOwnerProfileAuthority(currentGraph, otherGraph)).toThrow(
        'cannot transfer across application owners',
      );

      const mutableCapture = structuredClone(profile) as Record<string, unknown>;
      const expectedCapture = structuredClone(mutableCapture);
      const frozenOwner = {};
      const frozenGraph = {};
      captureApplicationProfileProviderAuthority(frozenOwner, profileProvider.id, mutableCapture as never);
      const mutableDescriptor = mutableCapture.descriptor as Record<string, unknown>;
      mutableDescriptor.id = 'profile:mutated-after-capture';
      grantApplicationProfileAuthority(frozenOwner, frozenGraph);
      expect(validateOwnerProfileAuthority(expectedCapture, frozenGraph, profileProvider.id)).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 240_000);
});

function authorityMutation(
  graph: ApplicationGraph,
  mode: 'replacement' | 'clone' | 'alias' | 'post-capture' | 'omitted' | 'forged' | 'duplicate' | 'reorder' | 'overwrite',
): ApplicationGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (node.kind !== 'provider' || node.id !== 'provider.workflow-engine.v1alpha1.primary') return node;
      const profile = node.config?.profile;
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return node;
      const config = { ...(node.config ?? {}) };
      const profileBranches = Array.isArray(Reflect.get(profile, 'branches'))
        ? Reflect.get(profile, 'branches') as readonly Record<string, unknown>[]
        : [];
      if (mode === 'omitted') {
        delete config.profile;
      } else if (mode === 'alias') {
        config.profile = { ...profile, selectedBy: 'schema.spec.alias' };
      } else if (mode === 'clone') {
        config.profile = { ...structuredClone(profile), selectedBy: 'schema.spec.clone' };
      } else if (mode === 'post-capture') {
        config.profile = structuredClone(profile);
        const descriptor = Reflect.get(profile, 'descriptor');
        if (descriptor && typeof descriptor === 'object' && !Array.isArray(descriptor)) {
          (config.profile as Record<string, unknown>).descriptor = { ...descriptor, discriminator: 'postCaptureForged' };
        }
      } else if (mode === 'forged') {
        config.profile = {
          ...structuredClone(profile),
          profileId: 'profile:forged:profile',
          selectedBy: 'schema.spec.forged',
        };
      } else if (mode === 'duplicate') {
        config.profile = { ...structuredClone(profile), branches: [...profileBranches, ...profileBranches.slice(0, 1)] } as never;
      } else if (mode === 'reorder') {
        config.profile = { ...structuredClone(profile), branches: [...profileBranches].reverse() } as never;
      } else if (mode === 'overwrite') {
        config.profile = { ...structuredClone(profile), profileId: 'profile:overwrite:profile' };
      } else {
        config.profile = {
          ...structuredClone(profile),
          profileId: 'profile:replacement:profile',
        };
      }
      return { ...node, config };
    }),
  };
}

function forgedCarrier(graph: ApplicationGraph): ApplicationGraph {
  Object.defineProperty(graph, '__archimancy_profile_authority_context__', {
    value: { resolve: () => ({}) },
    enumerable: false,
    configurable: true,
  });
  return graph;
}

function copiedCarrier(source: ApplicationGraph, target: ApplicationGraph): ApplicationGraph {
  for (const key of Reflect.ownKeys(source)) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (!descriptor || (typeof key === 'string' && descriptor.enumerable)) continue;
    Object.defineProperty(target, key, descriptor);
  }
  return target;
}

function replaceProfileSelector(value: unknown): any {
  if (typeof value === 'string') return value.replaceAll('schema.spec.profile', 'schema.spec.other');
  if (Array.isArray(value)) return value.map(replaceProfileSelector);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, candidate]) => [key, replaceProfileSelector(candidate)]));
  }
  return value;
}

function withManagedModel(graph: ApplicationGraph, workflowId: string): ApplicationGraph {
  const model = {
    id: 'model.c247-managed', kind: 'model', name: 'C247Managed', stability: 'stable',
    runtime: { nodeId: 'provider.c247-runtime', secretName: 'database', secretKey: 'url', secretNamespace: 'c247-authority-system', connectionEnvName: 'ARCHIMANCY_DATABASE_C247_URL' },
    managed: {
      store: { nodeId: 'provider.c247-store' }, runtime: { nodeId: 'provider.c247-runtime' }, status: { jsonSchema: { type: 'object' } },
      workflowEngine: { nodeId: 'provider.workflow-engine' },
      workflowBindings: [{ identifier: 'Run', kind: 'workflow', target: { nodeId: workflowId } }], finalizers: [],
    },
  } as unknown as ApplicationGraphNode;
  const runtime = { id: 'provider.c247-runtime', kind: 'provider', name: 'Runtime', stability: 'stable', interface: 'OperatorRuntime', implementation: 'distributed-operator-runtime', config: {} } as unknown as ApplicationGraphNode;
  const store = { id: 'provider.c247-store', kind: 'provider', name: 'Store', stability: 'stable', interface: 'ManagedModelStore', implementation: 'postgres-managed-model-store', config: { schema: 'public' } } as unknown as ApplicationGraphNode;
  const nodes = graph.nodes.map((node) => {
    if (node.id !== workflowId || node.kind !== 'workflow') return node;
    return {
      ...node,
      contract: {
        ...node.contract,
        input: { ...node.contract.input, jsonSchema: node.contract.input?.jsonSchema ?? {} },
        output: { ...node.contract.output, jsonSchema: node.contract.output?.jsonSchema ?? {} },
      },
    } as ApplicationGraphNode;
  });
  return { ...graph, nodes: [...nodes, model, runtime, store] };
}

function withStreamProcessor(graph: ApplicationGraph, workflowId: string): ApplicationGraph {
  const stream = {
    id: 'stream.c247-events', kind: 'stream', name: 'C247Events', stability: 'stable',
    partitionUnresolved: [], authorizationUnresolved: [],
  } as unknown as ApplicationGraphNode;
  const processor = {
    id: 'processor.c247-events', kind: 'streamProcessor', name: 'C247Events', stability: 'stable',
    source: { nodeId: stream.id }, handlerSource: 'export default async function handler() {}', handlerUnresolved: [],
    database: { secretName: 'database', secretKey: 'url', secretNamespace: 'c247-authority-system', connectionEnvName: 'ARCHIMANCY_DATABASE_C247_URL' },
    schedules: [{ alias: 'Run', target: { nodeId: workflowId }, contract: { name: 'c247.authority', version: 'v1', input: {}, output: {} } }],
    workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' }, delivery: 'at-least-once', invocation: 'event', idempotency: 'source-event-id', checkpoint: 'postgres', failure: 'pause', retry: { maxAttempts: 3, initialDelayMs: 100, maxDelayMs: 1000, mode: 'boundedExponentialBackoff', factor: 2 }, deployment: { replicas: 1, concurrency: 1, maxAckPending: 1 }, budgets: { timeoutMs: 1000, maxInputBytes: 1024 },
  } as unknown as ApplicationGraphNode;
  return { ...graph, nodes: [...graph.nodes, stream, processor] };
}

function withSchedule(graph: ApplicationGraph): ApplicationGraph {
  const scheduler = {
    id: 'provider.c247-scheduler', kind: 'provider', name: 'Scheduler', stability: 'stable', interface: 'Scheduler', implementation: 'hatchet-scheduler',
    config: { scheduler: {
      kind: 'hatchet-scheduler',
      workflowEngine: {
        kind: 'hatchet', name: 'c247-workflows', namespace: 'c247-authority-system', provision: false,
        workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'c247-worker', namespace: 'c247-authority-system' },
        tokenKey: 'HATCHET_CLIENT_TOKEN',
      },
    } },
  } as unknown as ApplicationGraphNode;
  const schedule = {
    id: 'schedule.c247-authority', kind: 'schedule', name: 'C247Schedule', stability: 'stable', scheduler: { interface: 'Scheduler', nodeId: scheduler.id }, definition: { id: 'c247.schedule.v1' },
  } as unknown as ApplicationGraphNode;
  return { ...graph, nodes: [...graph.nodes, scheduler, schedule] };
}

function recordMutatedRegistration(profileProvider: Extract<ApplicationGraphNode, { readonly kind: 'provider' }>, trustedProfile: Record<string, unknown>): unknown {
  const profile = profileProvider.config?.profile as Record<string, unknown>;
  const selection = {
    kind: 'application-provider-selection', selector: 'schema.spec.profile',
    cases: Object.fromEntries(variants.map((variant) => [variant, { kind: 'hatchet', name: 'c247-workflows', namespace: 'c247-authority-system', provision: false, workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'c247-worker', namespace: 'c247-authority-system' }, tokenKey: 'HATCHET_CLIENT_TOKEN' }])),
    default: { kind: 'hatchet', name: 'c247-workflows', namespace: 'c247-authority-system', provision: false, workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'c247-worker', namespace: 'c247-authority-system' }, tokenKey: 'HATCHET_CLIENT_TOKEN' },
  };
  const state = {
    defaults: {}, providers: { extensions: { 'WorkflowEngine@v1alpha1': selection } },
    graphNodes: [{ ...profileProvider, config: { ...profileProvider.config, profile } }],
    graphEdges: [], providerRequirements: [], providerBindings: [], workflowHandlers: new Map(), workflowHandlerGroups: new Map(), workflowWorkerDeclarations: new Map(),
  } as never;
  captureApplicationProfileProviderAuthority(state, profileProvider.id, trustedProfile as never);
  grantApplicationProfileAuthority(state, state);
  return recordApplicationWorkflowEngine(state);
}
