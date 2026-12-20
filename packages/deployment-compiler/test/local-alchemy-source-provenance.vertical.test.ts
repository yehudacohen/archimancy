import { expect, it } from 'vitest';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import { compileLocalRuntimeWorkloadContributions, compileSelectedLocalAlchemyApplicationPlan, rebindLocalRuntimeWorkloadArtifacts } from '../src/selected-local-alchemy-plan.js';
import { localRuntimeWorkloadFixture } from './fixtures/local-runtime-workloads.js';

function selected(sourceFile: string) {
  const input = localRuntimeWorkloadFixture();
  const sourceLocation = { file: sourceFile, line: 3, column: 7 };
  return { ...input, profile: input.plan.profile.id, implementationPlan: input.plan,
    graph: { ...input.graph, metadata: { ...input.graph.metadata, sourceLocation },
      nodes: input.graph.nodes.map(node => ({ ...node, sourceLocation })) } };
}

it('propagates one trusted source boundary through both runtime access and selected application provenance', () => {
  const workspaceRoot = '/private/inert-application';
  const absolute = selected(`${workspaceRoot}/src/features/application.ts`);
  const plan = compileSelectedLocalAlchemyApplicationPlan({ ...absolute, workspaceRoot });
  expect(plan.target.lifecycleAuthority).toBe('alchemy');
  expect(plan.semantic.nodes.every(node => node.provenance.every(value => value.location?.file === 'src/features/application.ts'))).toBe(true);
  // Omitting either propagation hunk causes one owning stage to reproduce the
  // actual009 absolute-source refusal, so this is also the causal revert seam.
  expect(() => compileSelectedLocalAlchemyApplicationPlan(absolute)).toThrow('outside the declared workspace root');
});

it('preserves already-relative provenance and refuses a foreign absolute callback file', () => {
  const relative = compileSelectedLocalAlchemyApplicationPlan(selected('./src/features/application.ts'));
  expect(relative.semantic.nodes.every(node => node.provenance.every(value => value.location?.file === 'src/features/application.ts'))).toBe(true);
  expect(() => compileSelectedLocalAlchemyApplicationPlan({ ...selected('/private/foreign-application/src/callback.ts'),
    workspaceRoot: '/private/inert-application' })).toThrow('outside the declared workspace root');
  expect(() => compileSelectedLocalAlchemyApplicationPlan({ ...selected('/private/inert-application-shadow/src/callback.ts'),
    workspaceRoot: '/private/inert-application' })).toThrow('outside the declared workspace root');
});

it('produces a bit-for-bit identical plan on warm workload rebinding and still fails closed on graph mutation', () => {
  const input = localRuntimeWorkloadFixture();
  const baseWorkloads = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [input.artifact] });
  const updatedArtifact = { ...input.artifact, source: '/private/inert-next/receiver.mjs', digest: `sha256:${'d'.repeat(64)}` as const };
  const reboundWorkloads = rebindLocalRuntimeWorkloadArtifacts(baseWorkloads, new Map([[`reactive:${input.artifact.nodeId}`, updatedArtifact]]), []);
  const shared = {
    graph: input.graph,
    profile: input.plan.profile.id,
    implementationPlan: input.plan,
    requirements: input.requirements,
    requirementsDigest: input.requirementsDigest,
  };
  // Prime baseline cache with initial workloads, then rebind with updated workloads.
  compileSelectedLocalAlchemyApplicationPlan({ ...shared, workloads: baseWorkloads });
  const fastPlan = compileSelectedLocalAlchemyApplicationPlan({ ...shared, workloads: reboundWorkloads });
  // Compare against a fresh cold compilation (distinct graph clone misses cache).
  const freshGraph = structuredClone(input.graph);
  const coldPlan = compileSelectedLocalAlchemyApplicationPlan({ ...shared, graph: freshGraph, workloads: reboundWorkloads });
  expect(digestApplicationDeploymentValue(fastPlan)).toBe(digestApplicationDeploymentValue(coldPlan));
  expect(fastPlan).toEqual(coldPlan);
  // Mutating the original graph must still be detected and fail closed.
  Object.assign(input.graph.metadata, { namespace: 'tampered-namespace' });
  expect(() => compileSelectedLocalAlchemyApplicationPlan({ ...shared, workloads: reboundWorkloads })).toThrow('SELECTED_LOCAL_ALCHEMY_WORKLOADS_INVALID');
});
