import * as Redacted from 'effect/Redacted';
import { applicationRuntimeArtifactId, applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { createNativeLocalRuntimePortPlacement } from '../../compiler/src/pipeline/local-runtime-port-allocation.js';
import { compileLocalRuntimeWorkloadContributions } from '../../deployment-compiler/src/local-runtime-workload-contributions.js';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { applicationLocalPostgresRuntimeBindingCapability } from '../src/local-postgres-connection.js';
import { createLocalApplicationEnvironment } from '../src/local-application-environment.js';
import { localRuntimeStateScopeFixture } from './fixtures/local-runtime-state-scope.js';

it('binds duplicate logical8080 to exact distinct process slots and receiver origin', async () => {
  const fixture = localRuntimeWorkloadFixture();
  const receiverNode = fixture.graph.nodes.find(node => node.kind === 'query');
  if (!receiverNode) throw new Error('Missing real selected query receiver');
  const receiverId = receiverNode.id;
  const endpointName = applicationRuntimeEndpointEnvironmentName(receiverId);
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const http = { ...fixture.artifact, role: 'http' as const,
    runtimeEndpoints: [{ nodeId: receiverId, environmentName: endpointName }] };
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const schedule = { ...fixture.artifact, nodeId: receiverId, name: 'inert-schedule-control', role: 'reactive' as const,
    source: '/private/inert/schedule-control.mjs', executionNodeIds: [receiverId], databaseConsumerNodeIds: [receiverId], frameworkCredentials: [], runtimeEndpoints: [] };
  const artifacts = [schedule, http];
  const placement = createNativeLocalRuntimePortPlacement({ application: fixture.graph.metadata.name, profile: fixture.plan.profile.id,
    artifacts, reservedPorts: [24339] });
  const workloads = compileLocalRuntimeWorkloadContributions({ ...fixture, artifacts, ports: placement.ports });
  const receiver = workloads.processes.find(value => value.artifact.nodeId === receiverId);
  const caller = workloads.processes.find(value => value.artifact.nodeId === http.nodeId);
  if (!caller || !receiver) throw new Error('Missing issued listener processes');
  const receiverPort = new URL(receiver.props.healthUrl).port;
  expect(new URL(caller.props.healthUrl).port).toBe('8080');
  expect(receiverPort).not.toBe('8080');
  expect(caller.dependencyNodeIds).toContain(`runtime:${applicationRuntimeArtifactId(schedule)}`);
  expect(receiver.artifact.readiness?.port).toBe(8080);
  const native = new Map(workloads.connections.map(connection => [connection.implementationId,
    applicationLocalPostgresRuntimeBindingCapability({ role: 'archimancy_runtime', hostname: '127.0.0.1', port: 24339,
      connection: Redacted.make('postgresql://inert@127.0.0.1:24339/archimancy') })]));
  const environment = createLocalApplicationEnvironment(native, undefined, undefined, undefined, localRuntimeStateScopeFixture(fixture.plan)); environment.select(workloads);
  const calledEnvironment = await environment.resolve(caller.props);
  const receiverEnvironment = await environment.resolve(receiver.props);
  for (const name of ['PORT', 'ARCHIMANCY_HTTP_PORT', 'ARCHIMANCY_HEALTH_PORT']) {
    expect(calledEnvironment[name]).toBe('8080'); expect(receiverEnvironment[name]).toBe(receiverPort);
  }
  expect(calledEnvironment[endpointName]).toBe(`http://127.0.0.1:${receiverPort}`);
  // Causal revert: preserving every generated logical port reproduces the
  // actual007 refusal at the owning WLC validator, before process effects.
  expect(() => compileLocalRuntimeWorkloadContributions({ ...fixture, artifacts,
    ports: artifacts.map(artifact => ({ artifactId: applicationRuntimeArtifactId(artifact), port: artifact.readiness?.port ?? 0 })) }))
    .toThrow('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID');
});
