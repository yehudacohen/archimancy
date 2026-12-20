import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { LocalRuntimeArtifactRefreshObservation } from '@archimancy/compiler/local-query-qualification';
import { applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { afterEach, describe, expect, it } from 'vitest';
import { applicationLocalPostgresResourceInputFromPlan } from '../../deployment-alchemy/src/local-postgres-resources.js';
import { compileLocalRuntimeWorkloadContributions } from '../../deployment-compiler/src/local-runtime-workload-contributions.js';
import { issueSelectedApplicationImplementationExecution } from '../../deployment-compiler/src/selected-implementation-execution.js';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import {
  createLocalNativeQueryServingLineage,
  type LocalNativeRootQueryCompiler,
  registerLocalNativeGenerationRetirement,
} from '../src/local-native-generation-retirement.js';
import {
  createLocalNativeOperationAuthority,
  type LocalNativeApplicationProcess,
  type LocalNativeArtifactRefresh,
  type LocalNativeCompilerExecutionAuthority,
  type LocalNativeFreshExecutionMaterialization,
  type LocalNativeSelectionIdentity,
  type TrustedLocalNativeSelection,
  proposeLocalNativeV071Mapping,
} from '../src/local-native-operation-authority.js';
import type { LocalNativeSourceRevision } from '../src/local-native-source-revision.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function createWarmRefreshFixture(options: {
  readonly requestNext: (generation: number) => ReturnType<LocalNativeRootQueryCompiler['requestNext']>;
  readonly onRetireCompiler?: (generation: number) => Promise<void>;
  readonly enablePrimeBound?: boolean;
}) {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-warm-root-refresh-'));
  const base = localRuntimeWorkloadFixture(undefined, undefined, {
    nativePostgresImage: `registry.invalid/postgres@sha256:${'a'.repeat(64)}`,
  });
  const store = await openLocalNativeAtomicOperationStore(join(root, 'state'), {
    operationId: 'development',
    application: base.graph.metadata.name,
    apiOwner: 'test:warm-root-refresh',
  });
  cleanup.push(async () => {
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const lineage = createLocalNativeQueryServingLineage();
  const events: string[] = [];
  const artifactRefreshCalls: LocalNativeArtifactRefresh[] = [];
  let generationCounter = 0;

  const makeRevision = (digestDigit: string): {
    readonly compilerExecution: LocalNativeCompilerExecutionAuthority;
    readonly selection: LocalNativeSelectionIdentity;
    readonly materialization: LocalNativeFreshExecutionMaterialization;
    readonly processes: readonly LocalNativeApplicationProcess[];
    readonly trusted: TrustedLocalNativeSelection;
    readonly generation: number;
  } => {
    const generation = ++generationCounter;
    const digest: `sha256:${string}` = `sha256:${digestDigit.repeat(64)}`;
    const artifact = {
      ...base.artifact,
      digest,
    };
    const workloads = compileLocalRuntimeWorkloadContributions({ ...base, artifacts: [artifact] });
    const selected = base.plan.bindings.map(binding => {
      const node = base.graph.nodes.find(entry => entry.kind === 'provider' && entry.config?.assemblyBinding
        && typeof entry.config.assemblyBinding === 'object' && Reflect.get(entry.config.assemblyBinding, 'bindingId') === binding.id);
      const implementation = base.plan.implementations.find(entry => entry.id === binding.implementation);
      if (!node || !implementation) throw new Error('Missing neutral selected binding');
      return { graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest };
    });
    const selectionAuthority = issueSelectedApplicationImplementationExecution({
      graph: base.graph,
      profile: base.plan.profile.id,
      selectedPlan: base.plan,
      requirements: base.requirements,
      requirementsDigest: base.requirementsDigest,
      selected,
    });
    const native = base.requirements.contributions.filter(entry => entry.implementation.identity.provider.export === 'Database.postgres.local');
    const resources = native.map(entry => applicationLocalPostgresResourceInputFromPlan(entry.contribution));
    const runtimeConnections = applicationImplementationRuntimeConnections(base.graph, base.plan)
      .filter(binding => native.some(entry => entry.implementation.id === binding.implementationId));
    const generated = { source: 'generated' as const };
    const members = selected.filter(binding => native.some(entry => entry.implementation.id === binding.implementationId)).map(binding => {
      const entry = native.find(row => row.implementation.id === binding.implementationId);
      const resource = resources.find(row => row.implementationId === binding.implementationId);
      if (!entry || !resource) throw new Error('Missing neutral physical binding');
      return {
        graphNodeId: binding.graphNodeId,
        bindingId: binding.bindingId,
        implementationId: binding.implementationId,
        configurationDigest: entry.implementation.identity.configurationDigest,
        physicalDeclarationDigest: digestApplicationDeploymentValue(entry.contribution),
        physical: {
          image: resource.image,
          dockerContext: resource.context,
          containerName: resource.containerName,
          volumeName: resource.volumeName,
          loopbackPort: resource.port,
          artifactRoot: dirname(resource.credentialFile),
        },
        administratorCredentialSource: generated,
        runtimeCredentialSource: generated,
      };
    });
    const selectedPlanDigest = digestApplicationDeploymentValue(base.plan);
    const workloadDigest = digestApplicationDeploymentValue(workloads);
    const materialization: LocalNativeFreshExecutionMaterialization = Object.freeze({
      apiVersion: 'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1',
      selectedPlanDigest,
      requirementsDigest: base.requirementsDigest,
      workloadDigest,
      runtimeConnections,
      localPostgres: resources.map(resource => {
        const entry = native.find(row => row.implementation.id === resource.implementationId);
        if (!entry) throw new Error('Missing neutral implementation');
        return {
          implementationId: resource.implementationId,
          configurationDigest: entry.implementation.identity.configurationDigest,
          resources: resource,
          administratorCredential: generated,
          runtimeCredential: generated,
        };
      }),
    });
    const selection: LocalNativeSelectionIdentity = Object.freeze({
      application: base.graph.metadata.name,
      profile: base.plan.profile.id,
      selectedPlanDigest,
      applicationPlanDigest: digestApplicationDeploymentValue({ selectedPlan: base.plan, workloads }),
      requirementsDigest: base.requirementsDigest,
      cohortDigest: digestApplicationDeploymentValue(members),
      executionMaterializationDigest: digestApplicationDeploymentValue(materialization),
      physicalResourceIds: [...native.flatMap(entry => entry.contribution.nodes.map(node => node.id)), ...workloads.contribution.nodes.map(node => node.id)],
      members,
      freshObservation: { genericSupervisorRecordPaths: [join(root, 'supervisor.json')] },
      workloads: {
        digest: workloadDigest,
        physicalResourceIds: workloads.contribution.nodes.map(node => node.id),
        processResourceIds: workloads.processes.map(process => process.nodeId),
      },
    });
    const compilerExecution: LocalNativeCompilerExecutionAuthority = Object.freeze({
      privateArtifactRoot: join(root, 'artifacts'),
      workloads,
      selectedPlan: base.plan,
      selectionAuthority,
      requirements: base.requirements,
      requirementsDigest: base.requirementsDigest,
      contributions: native.map(entry => ({ implementationId: entry.implementation.id, contribution: entry.contribution })),
      runtimeConnections,
      artifactDirectories: resources.map(resource => ({ implementationId: resource.implementationId, directory: dirname(resource.credentialFile) })),
    });
    const processes: readonly LocalNativeApplicationProcess[] = workloads.processes.map((process, index) => ({
      nodeId: process.nodeId,
      pid: 1000 + index,
      healthUrl: process.props.healthUrl,
      configurationDigest: process.props.configurationDigest,
    }));
    const trusted: TrustedLocalNativeSelection = Object.freeze({
      operationId: 'development',
      selection,
      executionMaterialization: materialization,
      compilerExecution,
      migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
    });

    const registerHooks = (rev: { readonly compilerExecution: LocalNativeCompilerExecutionAuthority; readonly generation: number }) => {
      registerLocalNativeGenerationRetirement(
        rev.compilerExecution,
        async assertCurrent => { await assertCurrent(); },
        async () => {},
        undefined,
        undefined,
        {
          ...(options.enablePrimeBound ? {
            async primeBound(assertCurrent) {
              await assertCurrent();
              events.push(`primeBound:${rev.generation}`);
              return Object.freeze({
                async retireCompiler() {
                  events.push(`retireBound:${rev.generation}`);
                  await options.onRetireCompiler?.(rev.generation);
                },
              });
            },
          } : {}),
          async openRoot(assertCurrent) {
            await assertCurrent();
            events.push(`openRoot:${rev.generation}`);
            return Object.freeze({
              async requestNext() {
                events.push(`requestNext:${rev.generation}`);
                return options.requestNext(rev.generation);
              },
              async retireCompiler() {
                events.push(`retireCompiler:${rev.generation}`);
                await options.onRetireCompiler?.(rev.generation);
              },
              observation: () => ({ processId: 4000 + rev.generation }),
            });
          },
          async prepare(_candidate, assertCurrent) {
            await assertCurrent();
            events.push(`prepare:${rev.generation}`);
            return Object.freeze({ kind: 'neutral-warm-token', from: rev.generation });
          },
          async reprove(_token, assertCurrent) {
            await assertCurrent();
            return workloads;
          },
          async select(_token, assertCurrent) {
            await assertCurrent();
            events.push(`select:${rev.generation}`);
            const next = makeRevision(String((rev.generation % 9) + 1));
            return next.trusted;
          },
        },
        lineage,
      );
    };
    registerHooks({ compilerExecution, generation });
    return { compilerExecution, selection, materialization, processes, trusted, generation };
  };

  const initial = makeRevision('1');
  let nextColdDigit = 5;
  const authority = createLocalNativeOperationAuthority(store, {
    async issue(_operationId, sourceRevision) {
      if (sourceRevision) {
        events.push('issue:sourceRevision');
        return makeRevision(String(nextColdDigit++)).trusted;
      }
      return initial.trusted;
    },
    async issueArtifactRefresh(_operationId, refresh) {
      events.push('issueArtifactRefresh');
      artifactRefreshCalls.push(refresh);
      refresh.observe?.({ kind: 'artifact-only', count: 1 });
      return makeRevision(String(nextColdDigit++)).trusted;
    },
  }, {
    async observe() {
      return {
        apiVersion: 'archimancy.localNativeFreshObservation/v1alpha1',
        observedAt: new Date().toISOString(),
        checks: ['artifact-roots', 'containers', 'generic-supervisor-records', 'host-ports', 'retained-volumes'],
        implementations: initial.selection.members.map(member => member.implementationId),
        genericSupervisorRecordPaths: initial.selection.freshObservation.genericSupervisorRecordPaths,
        daemonContexts: [...new Set(initial.selection.members.map(member => member.physical.dockerContext))].map(context => ({ context, daemonId: 'neutral-daemon' })),
        collisions: [],
      };
    },
  });

  const completion = {
    apiVersion: 'archimancy.localNativeApplicationCompletion/v1alpha1' as const,
    implementations: [...new Set(initial.selection.members.map(member => member.implementationId))].sort(),
    retainedIdentityDigest: `sha256:${'e'.repeat(64)}`,
  };

  return { authority, initial, events, artifactRefreshCalls, completion, makeRevision };
}

describe('local native warm root-query-body refresh fast-path', () => {
  it('uses warm root-query-body refresh across sequential edits without calling issueArtifactRefresh', async () => {
    const f = await createWarmRefreshFixture({
      requestNext: async () => Object.freeze({ kind: 'candidate' as const, candidate: Object.freeze({ kind: 'warm-candidate' }) }),
    });
    const observed: LocalRuntimeArtifactRefreshObservation[] = [];

    await f.authority.runApplication('development', true, async (_capability, lifecycle) => {
      await lifecycle.ready(f.initial.processes);
      await new Promise<void>(resolve => setImmediate(resolve));

      const first = await lifecycle.refresh({ observe: selection => observed.push(selection) });
      await lifecycle.beginUpdate(first);
      const firstProcesses = first.compilerExecution?.workloads?.processes.map((process, index) => ({
        nodeId: process.nodeId,
        pid: 1000 + index,
        healthUrl: process.props.healthUrl,
        configurationDigest: process.props.configurationDigest,
      })) ?? [];
      await lifecycle.ready(firstProcesses);
      await new Promise<void>(resolve => setImmediate(resolve));

      const second = await lifecycle.refresh({ observe: selection => observed.push(selection) });
      await lifecycle.beginUpdate(second);
      const secondProcesses = second.compilerExecution?.workloads?.processes.map((process, index) => ({
        nodeId: process.nodeId,
        pid: 1000 + index,
        healthUrl: process.props.healthUrl,
        configurationDigest: process.props.configurationDigest,
      })) ?? [];
      await lifecycle.ready(secondProcesses);
      return f.completion;
    });

    expect(f.artifactRefreshCalls).toHaveLength(0);
    expect(observed).toEqual([
      { kind: 'artifact-only', count: 1 },
      { kind: 'artifact-only', count: 1 },
    ]);
    expect(f.events).toContain('openRoot:1');
    expect(f.events).toContain('requestNext:1');
    expect(f.events).toContain('select:1');
    expect(f.events).toContain('openRoot:2');
    expect(f.events).toContain('requestNext:2');
    expect(f.events).toContain('select:2');
  });

  it.each([
    { kind: 'checkpoint-required' as const, reason: 'source' as const },
    { kind: 'unchanged' as const },
  ])('retires warm compiler and falls back fail-closed to issueArtifactRefresh on %j', async decision => {
    const f = await createWarmRefreshFixture({
      requestNext: async () => Object.freeze(decision),
    });
    const observed: LocalRuntimeArtifactRefreshObservation[] = [];

    await f.authority.runApplication('development', true, async (_capability, lifecycle) => {
      await lifecycle.ready(f.initial.processes);
      await new Promise<void>(resolve => setImmediate(resolve));
      const refreshed = await lifecycle.refresh({ observe: selection => observed.push(selection) });
      await lifecycle.beginUpdate(refreshed);
      const nextProcesses = refreshed.compilerExecution?.workloads?.processes.map((process, index) => ({
        nodeId: process.nodeId,
        pid: 1000 + index,
        healthUrl: process.props.healthUrl,
        configurationDigest: process.props.configurationDigest,
      })) ?? [];
      await lifecycle.ready(nextProcesses);
      return f.completion;
    });

    expect(f.artifactRefreshCalls).toHaveLength(1);
    expect(f.artifactRefreshCalls[0]?.previous).toBe(f.initial.compilerExecution);
    expect(observed).toEqual([{ kind: 'artifact-only', count: 1 }]);
    expect(f.events.indexOf('retireCompiler:1')).toBeGreaterThan(-1);
    expect(f.events.indexOf('retireCompiler:1')).toBeLessThan(f.events.indexOf('issueArtifactRefresh'));
  });

  it('passes the cold baseline compiler to issueArtifactRefresh when a cold fallback follows a warm query edit', async () => {
    const f = await createWarmRefreshFixture({
      requestNext: async generation => generation === 1
        ? Object.freeze({ kind: 'candidate' as const, candidate: Object.freeze({ kind: 'warm-candidate' }) })
        : Object.freeze({ kind: 'checkpoint-required' as const, reason: 'source' as const }),
    });

    await f.authority.runApplication('development', true, async (_capability, lifecycle) => {
      await lifecycle.ready(f.initial.processes);
      await new Promise<void>(resolve => setImmediate(resolve));

      // Edit 1: warm root-query-body hit (W0 -> W1)
      const warmEdit = await lifecycle.refresh();
      await lifecycle.beginUpdate(warmEdit);
      const warmProcesses = warmEdit.compilerExecution?.workloads?.processes.map((process, index) => ({
        nodeId: process.nodeId,
        pid: 1000 + index,
        healthUrl: process.props.healthUrl,
        configurationDigest: process.props.configurationDigest,
      })) ?? [];
      await lifecycle.ready(warmProcesses);
      await new Promise<void>(resolve => setImmediate(resolve));

      // Edit 2: non-query edit falls back to issueArtifactRefresh with cold baseline W0
      const coldEdit = await lifecycle.refresh();
      await lifecycle.beginUpdate(coldEdit);
      const coldProcesses = coldEdit.compilerExecution?.workloads?.processes.map((process, index) => ({
        nodeId: process.nodeId,
        pid: 1000 + index,
        healthUrl: process.props.healthUrl,
        configurationDigest: process.props.configurationDigest,
      })) ?? [];
      await lifecycle.ready(coldProcesses);
      await new Promise<void>(resolve => setImmediate(resolve));
      return f.completion;
    });

    expect(f.artifactRefreshCalls).toHaveLength(1);
    expect(f.artifactRefreshCalls[0]?.previous).toBe(f.initial.compilerExecution);
    expect(f.events.indexOf('retireCompiler:2')).toBeGreaterThan(-1);
    expect(f.events.indexOf('retireCompiler:2')).toBeLessThan(f.events.indexOf('issueArtifactRefresh'));
    expect(f.events).toContain('openRoot:3');
  });

  it('retires an open warm compiler writer before issuing a prepared sourceRevision refresh', async () => {
    const f = await createWarmRefreshFixture({
      requestNext: async () => Object.freeze({ kind: 'unchanged' as const }),
    });
    const sourceRevision: LocalNativeSourceRevision = {
      entrypoint: '/tmp/neutral-prepared/application.ts',
      assertCurrent: async () => {},
    };

    await f.authority.runApplication('development', true, async (_capability, lifecycle) => {
      await lifecycle.ready(f.initial.processes);
      await new Promise<void>(resolve => setImmediate(resolve));
      await lifecycle.refresh({ sourceRevision });
      return f.completion;
    });

    expect(f.events.indexOf('retireCompiler:1')).toBeGreaterThan(-1);
    expect(f.events.indexOf('retireCompiler:1')).toBeLessThan(f.events.indexOf('issue:sourceRevision'));
  });

  it('never swallows unconfirmed warm compiler retirement failures', async () => {
    const unconfirmed = Object.assign(new Error('LOCAL_DEV_QUERY_API_RUNTIME_RETIREMENT_UNCONFIRMED'), {
      code: 'LOCAL_DEV_QUERY_API_RUNTIME_RETIREMENT_UNCONFIRMED',
    });
    const f = await createWarmRefreshFixture({
      requestNext: async () => Object.freeze({ kind: 'checkpoint-required' as const, reason: 'source' as const }),
      onRetireCompiler: async () => { throw unconfirmed; },
    });

    await f.authority.runApplication('development', true, async (_capability, lifecycle) => {
      await lifecycle.ready(f.initial.processes);
      await new Promise<void>(resolve => setImmediate(resolve));
      await expect(lifecycle.refresh()).rejects.toBe(unconfirmed);
      return f.completion;
    });

    expect(f.artifactRefreshCalls).toHaveLength(0);
  });

  it('starts bound warm root-query priming during startup before Ready and retires it if startup fails', async () => {
    const f = await createWarmRefreshFixture({
      enablePrimeBound: true,
      requestNext: async () => Object.freeze({ kind: 'unchanged' as const }),
    });
    let sawBoundPrimeBeforeReady = false;
    await f.authority.runApplication('development', true, async (_capability, lifecycle) => {
      await new Promise<void>(resolve => setImmediate(resolve));
      sawBoundPrimeBeforeReady = f.events.includes('primeBound:1') && !f.events.includes('openRoot:1');
      await lifecycle.ready(f.initial.processes);
      await new Promise<void>(resolve => setImmediate(resolve));
      return f.completion;
    });
    expect(sawBoundPrimeBeforeReady).toBe(true);
    expect(f.events).toContain('openRoot:1');
    expect(f.events).not.toContain('retireBound:1');

    const failed = await createWarmRefreshFixture({
      enablePrimeBound: true,
      requestNext: async () => Object.freeze({ kind: 'unchanged' as const }),
    });
    await expect(failed.authority.runApplication('development', true, async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
      throw new Error('NEUTRAL_STARTUP_FAILURE');
    })).rejects.toThrow('NEUTRAL_STARTUP_FAILURE');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(failed.events).toContain('primeBound:1');
    expect(failed.events).toContain('retireBound:1');
  });
});
