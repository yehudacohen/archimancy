import { describe, expect, it } from 'vitest';
import { compileLocalRuntimeWorkloadContributions } from '../src/local-runtime-workload-contributions.js';
import { localRuntimeWorkloadFixture } from './fixtures/local-runtime-workloads.js';

describe('DX-2 LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED actionable fix-it diagnostic', () => {
  it('reports workload identity, unlowered provider reason, invariant, and profile.provide fix', () => {
    const fixture = localRuntimeWorkloadFixture(undefined, undefined, {
      nativeWorkflow: true,
      nativeScheduler: true,
    });
    const provider = fixture.graph.nodes.find(
      (value) => value.kind === 'provider' && value.interface === 'Scheduler',
    );
    if (!provider) throw new Error('Missing Scheduler provider in fixture.');

    const artifact = {
      ...fixture.artifact,
      executionNodeIds: [...(fixture.artifact.executionNodeIds ?? []), provider.id],
    };
    const missingBinding = {
      ...fixture,
      graph: {
        ...fixture.graph,
        nodes: fixture.graph.nodes.map((value) =>
          value.id === provider.id && value.kind === 'provider' ? { ...value, config: {} } : value,
        ),
      },
      artifacts: [artifact],
    };

    expect(() => compileLocalRuntimeWorkloadContributions(missingBinding)).toThrow(
      /^LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED: [\s\S]*providers=provider\.scheduler[\s\S]*Workload "[\s\S]*Scheduler[\s\S]*Invariant:[\s\S]*Fix: Bind Scheduler in this profile with profile\.provide\(Scheduler, <localProvider>\)\./u,
    );
  });
});
