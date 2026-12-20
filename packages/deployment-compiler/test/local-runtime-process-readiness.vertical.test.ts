// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { expect, it } from 'vitest';
import { applicationRuntimeArtifactId, applicationRuntimeEndpointEnvironmentName, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { compileLocalSupervisorPlan } from '../src/local-supervisor-plan.js';
import { compileLocalRuntimeWorkloadContributions } from '../src/selected-local-alchemy-plan.js';
import { localRuntimeWorkloadFixture } from './fixtures/local-runtime-workloads.js';

it('detects genuine query receiver startup cycles before native issuance without any WorkflowGateway', () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { additionalReceiver: true });
  const other = input.graph.nodes.find(node => node.kind === 'gateway' && node.name === 'other-items');
  if (!other) throw new Error('Missing genuinely authored second query receiver');
  const second: ApplicationRuntimeArtifact = { ...input.artifact, nodeId: other.id, name: other.name,
    executionNodeIds: [other.id], runtimeEndpoints: [{ nodeId: input.artifact.nodeId, environmentName: applicationRuntimeEndpointEnvironmentName(input.artifact.nodeId) }] };
  const request = { ...input, artifacts: [input.artifact, second],
    ports: [...input.ports, { artifactId: applicationRuntimeArtifactId(second), port: 24345 }] };
  const normal = compileLocalRuntimeWorkloadContributions(request);
  expect(normal.workflowGateways).toBeUndefined();
  expect(normal.processes.find(process => process.artifact.nodeId === other.id)?.dependencyNodeIds).toContain('runtime:' + applicationRuntimeArtifactId(input.artifact));
  const back = { nodeId: other.id, environmentName: applicationRuntimeEndpointEnvironmentName(other.id) };
  expect(() => compileLocalRuntimeWorkloadContributions({ ...request, artifacts: [{ ...input.artifact, runtimeEndpoints: [back] }, second] }))
    .toThrow('LOCAL_RUNTIME_WORKLOAD_DEPENDENCY_CYCLE');
  const late = compileLocalRuntimeWorkloadContributions({ ...request, artifacts: [{ ...input.artifact,
    runtimeEndpoints: [{ ...back, requiredAt: 'invocation' }] }, second] });
  expect(late.processes.find(process => process.artifact.nodeId === input.artifact.nodeId)?.props.environmentNames).toContain(back.environmentName);
});

it('refuses unknown endpoint phases at native and legacy plan entry points', () => {
  const input = localRuntimeWorkloadFixture();
  // typecast: A malformed persisted phase must never be interpreted as startup or invocation.
  const artifact: ApplicationRuntimeArtifact = { ...input.artifact, runtimeEndpoints: [{ nodeId: input.artifact.nodeId,
    environmentName: applicationRuntimeEndpointEnvironmentName(input.artifact.nodeId), requiredAt: 'later' as never }] };
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [artifact] })).toThrow('WORKLOAD_CONNECTION_ARTIFACT_INVALID');
  expect(() => compileLocalSupervisorPlan({ graph: input.graph, target: 'aws-local', profile: 'local',
    projectDigest: 'sha256:' + 'a'.repeat(64), runtimeArtifacts: [artifact], applicationHostFrameworkCredentials: [] }))
    .toThrow('LOCAL_RUNTIME_ENDPOINT_PHASE_INVALID');
});
