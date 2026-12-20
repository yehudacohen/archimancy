import { expect, it } from 'vitest';
import { applicationLocalHatchetSchedulerDependency } from '../src/local-hatchet-scheduler.js';
import { compileLocalRuntimeWorkloadContributions } from '../src/local-runtime-workload-contributions.js';
import { localRuntimeWorkloadFixture } from './fixtures/local-runtime-workloads.js';

it('binds the selected Hatchet Scheduler to its one owned engine and projects only the SDK consumer', () => {
  const f = localRuntimeWorkloadFixture(undefined, undefined, { nativeWorkflow: true, nativeScheduler: true });
  const scheduler = f.plan.implementations.find(value => value.identity.provider.export === 'Scheduler.hatchet');
  const engine = f.plan.implementations.find(value => value.identity.provider.export === 'WorkflowEngine.hatchet');
  const provider = f.graph.nodes.find(value => value.kind === 'provider' && value.interface === 'Scheduler');
  if (!scheduler || !engine || !provider) throw new Error('Missing genuine selected scheduler');
  const edge = applicationLocalHatchetSchedulerDependency(scheduler, f.plan);
  expect(edge).toMatchObject({ dependency: engine.id, slot: 'workflow-engine', visibility: 'private', operations: ['workflow.schedule'] });
  const artifact = { ...f.artifact, executionNodeIds: [...(f.artifact.executionNodeIds ?? []), provider.id] };
  const workloads = compileLocalRuntimeWorkloadContributions({ ...f, artifacts: [artifact] });
  expect(workloads.workflows).toEqual([expect.objectContaining({ workloadIdentity: workloads.processes[0]?.nodeId,
    implementationId: engine.id, artifactDirectory: '/private/inert/hatchet-artifacts' })]);
  expect(workloads.processes[0]?.props.environmentNames).toEqual(expect.arrayContaining([
    'HATCHET_CLIENT_HOST_PORT', 'HATCHET_CLIENT_API_URL', 'HATCHET_CLIENT_TLS_STRATEGY', 'HATCHET_CLIENT_TOKEN',
  ]));
  expect(workloads.processes[0]?.dependencyNodeIds).toContain(workloads.workflows?.[0]?.readinessNodeId);
  expect(workloads.contribution.nodes.some(node => node.id.includes(scheduler.id))).toBe(false);
  // Exact selected dependency and capability; arbitrary workflow-dependent members remain refused.
  expect(applicationLocalHatchetSchedulerDependency({ ...scheduler, runtimeAdapter: '@foreign/runtime' }, f.plan)).toBeUndefined();
  const externalEngine: typeof engine = { ...engine, lifecycle: 'external' };
  const foreignEngine: typeof engine = { ...engine,
    identity: { ...engine.identity, provider: { ...engine.identity.provider, package: '@foreign/workflow' } } };
  for (const replacement of [externalEngine, foreignEngine]) {
    expect(applicationLocalHatchetSchedulerDependency(scheduler, { ...f.plan,
      implementations: f.plan.implementations.map(value => value.id === engine.id ? replacement : value) })).toBeUndefined();
  }
  expect(applicationLocalHatchetSchedulerDependency(scheduler, { ...f.plan, dependencies: [] })).toBeUndefined();
  expect(applicationLocalHatchetSchedulerDependency(scheduler, { ...f.plan, dependencies: f.plan.dependencies.map(value =>
    value.consumer === scheduler.id ? { ...value, operations: ['workflow.invoke'] } : value) })).toBeUndefined();
  const missing = { ...f, graph: { ...f.graph, nodes: f.graph.nodes.map(value => value.id === provider.id && value.kind === 'provider'
    ? { ...value, config: {} } : value) }, artifacts: [artifact] };
  expect(() => compileLocalRuntimeWorkloadContributions(missing)).toThrow('LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED');
});

it('does not project scheduler SDK credentials into a workload that never reaches the scheduler', () => {
  const f = localRuntimeWorkloadFixture(undefined, undefined, { nativeWorkflow: true, nativeScheduler: true });
  expect(f.plan.implementations.some(value => value.identity.provider.export === 'Scheduler.hatchet')).toBe(true);
  const workloads = compileLocalRuntimeWorkloadContributions(f);
  expect(workloads.workflows ?? []).toEqual([]);
  for (const process of workloads.processes) {
    expect(process.props.environmentNames.some(name => name.startsWith('HATCHET_CLIENT_'))).toBe(false);
  }
});
