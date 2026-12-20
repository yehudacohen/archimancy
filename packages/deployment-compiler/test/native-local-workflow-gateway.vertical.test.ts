import type { ApplicationGraphNode, ApplicationMcpServerNode, ApplicationProviderNode } from '@archimancy/core';
import { applicationRuntimeArtifactId, applicationRuntimeEndpointEnvironmentName, type ApplicationRuntimeArtifact, type ApplicationRuntimeEndpointDependency } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { compileLocalRuntimeWorkloadContributions, isIssuedLocalRuntimeWorkloadContributions } from '../src/selected-local-alchemy-plan.js';
import { nativeWorkflowGatewayFixture } from './fixtures/native-workflow-gateway.js';

it('closes exact native gateway callers over the existing process resource and retained authority', () => {
  const input = nativeWorkflowGatewayFixture();
  const compiled = compileLocalRuntimeWorkloadContributions(input);
  const gateway = compiled.workflowGateways?.[0];
  if (!gateway) throw new Error('Missing gateway');
  const authority = compiled.processes.find(process => process.nodeId === compiled.localResourceAuthority?.workloadIdentity);
  const worker = compiled.processes.find(process => process.nodeId === gateway.workloadIdentity);
  const caller = compiled.processes.find(process => process.nodeId === gateway.callers[0]?.workloadIdentity);
  expect(compiled.processes).toHaveLength(3);
  expect(isIssuedLocalRuntimeWorkloadContributions(compiled)).toBe(true);
  expect(authority?.props).toMatchObject({ healthUrl: 'http://127.0.0.1:24342/healthz',
    readinessChecks: [{ url: 'http://127.0.0.1:24342/healthz', bearerEnvironmentName: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN', tokenFormat: 'literal' }] });
  expect(worker?.dependencyNodeIds).toContain(authority?.nodeId);
  expect(caller?.dependencyNodeIds).toContain(worker?.nodeId);
  expect(worker?.props.readinessChecks).toContainEqual({ url: 'http://127.0.0.1:24343/readyz', bearerEnvironmentName: 'ARCHIMANCY_LOCAL_WORKFLOW_CALLERS', tokenFormat: 'workflow-callers' });
  expect(caller?.props.sensitiveEnvironmentNames).toContain('ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN');
  expect(caller?.props.environmentNames).not.toContain('ARCHIMANCY_LOCAL_RESOURCE_TOKEN');
  expect(authority?.props.environmentNames).not.toContain('ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN');
  expect(JSON.stringify(compiled)).not.toContain('Bearer ');
});

it('refuses missing or conflicting gateway allocations and unowned callers before effects', () => {
  const input = nativeWorkflowGatewayFixture();
  const { workflowGateway, ...missing } = input;
  expect(() => compileLocalRuntimeWorkloadContributions(missing)).toThrow('LOCAL_WORKFLOW_GATEWAY_BINDING_UNRESOLVED');
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, workflowGateway: {
    // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
    ...workflowGateway, gateways: [{ ...workflowGateway.gateways[0]!, port: input.ports[0]!.port }] } })).toThrow('ALLOCATION_INVALID');
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const worker = input.artifacts[1]!;
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const changed = { ...worker, workflowGateway: { ...worker.workflowGateway!, callers: [{ nodeId: 'foreign', identity: 'system:serviceaccount:inert-system:foreign' }] } };
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [input.artifact, changed] })).toThrow('CALLER_UNRESOLVED');
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const self = { ...worker, workflowGateway: { ...worker.workflowGateway!, callers: [{ nodeId: worker.nodeId, identity: 'system:serviceaccount:inert-system:self' }] } };
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [input.artifact, self] })).toThrow('CALLER_AMBIGUOUS');
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const reserved = { ...input.artifact, frameworkCredentials: [{ kind: 'internal-operation' as const, environmentName: 'ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN' }] };
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [reserved, worker] })).toThrow('WORKLOAD_CONNECTION_ARTIFACT_INVALID');
});


it('retains exact admission state across content-addressed runtime generations and preserves selected drain budget', () => {
  const input = nativeWorkflowGatewayFixture();
  const first = compileLocalRuntimeWorkloadContributions({ ...input, cwd: '/private/inert/runtime/first' });
  const next = compileLocalRuntimeWorkloadContributions({ ...input, cwd: '/private/inert/runtime/next',
    artifacts: input.artifacts.map(artifact => artifact.role === 'workflow' ? { ...artifact,
      source: '/private/inert/runtime/next/worker.mjs', digest: `sha256:${'f'.repeat(64)}` } : artifact),
    workflowGateway: { ...input.workflowGateway, authority: { ...input.workflowGateway.authority,
      source: '/private/inert/runtime/next/local-resource-authority.mjs' } } });
  expect(first.localResourceAuthority?.statePath).toBe(input.workflowGateway.authority.statePath);
  expect(next.localResourceAuthority?.statePath).toBe(first.localResourceAuthority?.statePath);
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const priorWorker = first.processes.find(process => process.artifact.role === 'workflow')!;
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const nextWorker = next.processes.find(process => process.artifact.role === 'workflow')!;
  const selected = input.graph.nodes.find(node => node.id === priorWorker.artifact.nodeId);
  if (selected?.kind !== 'workflowWorker') throw new Error('Missing selected worker');
  expect(priorWorker.props.shutdownTimeoutMs).toBe(selected.deployment.gracefulShutdownSeconds * 1000 + 3000);
  expect(nextWorker.props.shutdownTimeoutMs).toBe(priorWorker.props.shutdownTimeoutMs);
  expect(nextWorker.props.configurationDigest).not.toBe(priorWorker.props.configurationDigest);
  expect(first.localResourceAuthority?.statePath).not.toContain('/runtime/first/');
  expect(next.localResourceAuthority?.statePath).not.toContain('/runtime/next/');
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, workflowGateway: {
    ...input.workflowGateway, authority: { ...input.workflowGateway.authority, statePath: 'relative/state.json' } } }))
    .toThrow('LOCAL_WORKFLOW_GATEWAY_AUTHORITY_STATE_INVALID');
  const unsupported = { ...input.graph, nodes: input.graph.nodes.map(node => node.id === selected.id
    && node.kind === 'workflowWorker' ? { ...node, deployment: { ...node.deployment, gracefulShutdownSeconds: 118 } } : node) };
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, graph: unsupported }))
    .toThrow('LOCAL_RUNTIME_WORKFLOW_DRAIN_UNSUPPORTED');
});

function mutuallyCallingHostFixture() {
  const input = nativeWorkflowGatewayFixture();
  const [caller, worker] = input.artifacts;
  const server = input.graph.nodes.find(node => node.id === caller?.nodeId);
  if (!caller || !worker?.workflowGateway || server?.kind !== 'server') throw new Error('Missing real selected workflow fixture');
  const secondServer = { ...server, id: 'server.additional', name: 'additional' };
  const host = { id: 'provider.neutral-host', name: 'neutral-host', kind: 'provider', stability: 'experimental',
    interface: 'ApplicationHost', implementation: 'managed-application-host', config: { host: { port: 24345 } } } satisfies ApplicationProviderNode;
  const second: ApplicationRuntimeArtifact = { ...caller, nodeId: secondServer.id, name: secondServer.name, executionNodeIds: [secondServer.id] };
  const endpoint = (nodeId: string): ApplicationRuntimeEndpointDependency => ({ nodeId, environmentName: applicationRuntimeEndpointEnvironmentName(nodeId) });
  const hostArtifact: ApplicationRuntimeArtifact = { ...caller, nodeId: host.id, name: host.name, executionNodeIds: [host.id],
    runtimeEndpoints: [endpoint(caller.nodeId), endpoint(second.nodeId)] };
  const actorWorker: ApplicationRuntimeArtifact = { ...worker, runtimeEndpoints: [{ ...endpoint(host.id), requiredAt: 'invocation' }],
    workflowGateway: { ...worker.workflowGateway, callers: [...worker.workflowGateway.callers,
      { nodeId: second.nodeId, identity: 'system:serviceaccount:inert-system:additional' }] } };
  return { ...input, graph: { ...input.graph, nodes: [...input.graph.nodes, secondServer, host] },
    artifacts: [caller, second, actorWorker, hostArtifact],
    ports: [ ...input.ports, { artifactId: applicationRuntimeArtifactId(second), port: 24344 },
      { artifactId: applicationRuntimeArtifactId(hostArtifact), port: 24345 } ] };
}

it('admits exact host/HTTP callers/worker closure with invocation-only actor host location', () => {
  const input = mutuallyCallingHostFixture(), compiled = compileLocalRuntimeWorkloadContributions(input);
  const host = compiled.processes.find(process => process.artifact.nodeId === 'provider.neutral-host');
  const worker = compiled.processes.find(process => process.artifact.role === 'workflow');
  if (!host || !worker) throw new Error('Missing actual compiled host/worker');
  expect(host.dependencyNodeIds).toContain('runtime:http:' + input.artifacts[0]?.nodeId);
  expect(host.dependencyNodeIds).toContain('runtime:http:server.additional');
  expect(worker.dependencyNodeIds).not.toContain(host.nodeId);
  expect(worker.dependencyNodeIds).toContain(compiled.localResourceAuthority?.workloadIdentity);
  const key = applicationRuntimeEndpointEnvironmentName(host.artifact.nodeId);
  expect(worker.props.environmentNames).toContain(key);
  expect(worker.artifact.runtimeEndpoints).toContainEqual({ nodeId: host.artifact.nodeId, environmentName: key, requiredAt: 'invocation' });
  for (const caller of compiled.workflowGateways?.[0]?.callers ?? []) {
    expect(compiled.processes.find(process => process.nodeId === caller.workloadIdentity)?.dependencyNodeIds).toContain(worker.nodeId);
  }
});

it('keeps unphased and explicitly startup actor-host endpoints as hard cyclic prerequisites', () => {
  // typecast: Both legacy omission and explicit startup retain the same hard edge.
  for (const requiredAt of [undefined, 'startup'] as const) {
    const input = mutuallyCallingHostFixture();
    const artifacts = input.artifacts.map(artifact => artifact.role === 'workflow' ? { ...artifact,
      runtimeEndpoints: (artifact.runtimeEndpoints ?? []).map(({ requiredAt: _previousPhase, ...endpoint }) => ({ ...endpoint, ...(requiredAt ? { requiredAt } : {}) })) } : artifact);
    expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts })).toThrow('LOCAL_WORKFLOW_GATEWAY_DEPENDENCY_CYCLE');
  }
});

// typecast: Finite inventory role variants exercise the generic ordered executor, not separate emitter/live qualifications.
// An MCP artifact executes an MCP server node; the other roles keep the fixture's server node.
function mcpServerNode(node: ApplicationGraphNode): ApplicationMcpServerNode {
  return { id: node.id, name: node.name, kind: 'mcpServer', stability: node.stability,
    protocol: { preferred: '2026-07-28', supported: ['2026-07-28', '2025-11-25'], sdk: '@modelcontextprotocol/client@2.4.0',
      extensions: ['io.modelcontextprotocol/oauth-client-credentials/v1'] },
    path: '/mcp', authorizationServers: [], scopes: [], tools: [],
    catalogBinding: { mode: 'stateless-served-revisions', authorization: 'revalidate-every-call', ambiguousNames: 'rediscover' },
    transport: { kind: 'streamable-http', protectedResourceMetadata: true, tokenPassthrough: 'forbidden',
      maximumRequestBytes: 1_048_576, maximumResponseBytes: 1_048_576 } };
}

it.each(['http', 'reactive', 'agent', 'mcp', 'job', 'processor', 'lakehouse'] as const)('still refuses ordinary startup endpoint cycles in the %s inventory family', role => {
  const input = mutuallyCallingHostFixture();
  const graph = role === 'mcp'
    ? { ...input.graph, nodes: input.graph.nodes.map(node => node.id === input.artifact.nodeId ? mcpServerNode(node) : node) }
    : input.graph;
  const artifacts = input.artifacts.map(artifact => artifact.nodeId === input.artifact.nodeId ? { ...artifact, role,
    runtimeEndpoints: [{ nodeId: 'provider.neutral-host', environmentName: applicationRuntimeEndpointEnvironmentName('provider.neutral-host') }] } : artifact);
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, graph, artifacts,
    ports: input.ports.map(port => port.artifactId === applicationRuntimeArtifactId(input.artifact)
      ? { ...port, artifactId: role + ':' + input.artifact.nodeId } : port) })).toThrow('LOCAL_WORKFLOW_GATEWAY_DEPENDENCY_CYCLE');
});

it('still refuses mutual workflow callers rather than treating caller edges as late-bound locations', () => {
  const input = mutuallyCallingHostFixture();
  const original = input.artifacts.find(artifact => artifact.role === 'workflow');
  const node = input.graph.nodes.find(candidate => candidate.id === original?.nodeId);
  if (!original?.workflowGateway || node?.kind !== 'workflowWorker') throw new Error('Missing original worker');
  const secondNode = { ...node, id: 'workflow-worker.other', name: 'other-worker' };
  const second: ApplicationRuntimeArtifact = { ...original, nodeId: secondNode.id, name: secondNode.name, executionNodeIds: [secondNode.id],
    workflowGateway: { ...original.workflowGateway, endpoint: 'http://other-worker:24347',
      callers: [{ nodeId: original.nodeId, identity: 'system:serviceaccount:inert-system:original-worker' }] } };
  const originalGateway = original.workflowGateway;
  const artifacts: ApplicationRuntimeArtifact[] = input.artifacts.map(artifact => artifact === original ? { ...original, workflowGateway: {
    ...originalGateway, callers: [...originalGateway.callers,
      { nodeId: secondNode.id, identity: 'system:serviceaccount:inert-system:other-worker' }] } } : artifact);
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, graph: { ...input.graph, nodes: [...input.graph.nodes, secondNode] },
    artifacts: [...artifacts, second], ports: [...input.ports, { artifactId: applicationRuntimeArtifactId(second), port: 24346 }],
    workflowGateway: { ...input.workflowGateway, gateways: [...input.workflowGateway.gateways,
      { artifactId: applicationRuntimeArtifactId(second), port: 24347 }] } })).toThrow('LOCAL_WORKFLOW_GATEWAY_DEPENDENCY_CYCLE');
});

it('still refuses a missing receiver for an invocation-only endpoint before effects', () => {
  const input = mutuallyCallingHostFixture();
  const host = input.artifacts.find(artifact => artifact.nodeId === 'provider.neutral-host');
  if (!host) throw new Error('Missing neutral host');
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input,
    artifacts: input.artifacts.filter(artifact => artifact !== host),
    ports: input.ports.filter(port => port.artifactId !== applicationRuntimeArtifactId(host)) }))
    .toThrow('LOCAL_RUNTIME_WORKLOAD_ENDPOINT_UNRESOLVED');
});

// This fixture exercises native scheduling/projection, not cross-caller GET
// authorization. The query emitter's qualification refusal remains in force.
it('projects invocation-only reader credentials and endpoint without a cyclic startup-ready edge', () => {
  const input = nativeWorkflowGatewayFixture();
  const [reader, worker] = input.artifacts;
  if (!reader || !worker?.workflowGateway) throw new Error('Missing neutral reader/worker');
  const originalGateway = worker.workflowGateway;
  const readWorker = { ...worker,
    runtimeEndpoints: [{ nodeId: reader.nodeId, environmentName: applicationRuntimeEndpointEnvironmentName(reader.nodeId) }],
    workflowGateway: { ...worker.workflowGateway, callers: worker.workflowGateway.callers.map(caller => ({ ...caller, requiredAt: 'invocation' as const })) } }; // typecast: Closed compiler-authored invocation phase.
  const compiled = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [reader, readWorker] });
  const selectedReader = compiled.processes.find(process => process.artifact.nodeId === reader.nodeId);
  const selectedWorker = compiled.processes.find(process => process.artifact.nodeId === worker.nodeId);
  if (!selectedReader || !selectedWorker) throw new Error('Missing real lowered reader/worker');
  expect(selectedReader.dependencyNodeIds).not.toContain(selectedWorker.nodeId);
  expect(selectedWorker.dependencyNodeIds).toContain(selectedReader.nodeId);
  expect(selectedWorker.dependencyNodeIds).toContain(compiled.localResourceAuthority?.workloadIdentity);
  expect(selectedReader.props.environmentNames).toContain('ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS');
  expect(selectedReader.props.sensitiveEnvironmentNames).toContain('ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN');
  expect(selectedReader.props.environmentNames).not.toContain('ARCHIMANCY_LOCAL_RESOURCE_TOKEN');
  expect(compiled.workflowGateways?.[0]?.callers).toContainEqual({ workloadIdentity: selectedReader.nodeId,
    identity: 'system:serviceaccount:inert-system:inert-caller', requiredAt: 'invocation' });
  // Omitting the phase restores the real cycle, not a soft-edge default.
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [reader, { ...readWorker,
    workflowGateway: originalGateway }] })).toThrow('LOCAL_WORKFLOW_GATEWAY_DEPENDENCY_CYCLE');
});

it('refuses unknown workflow-caller phases rather than silently treating them as invocation-only', () => {
  const input = nativeWorkflowGatewayFixture(), worker = input.artifacts.find(artifact => artifact.workflowGateway);
  const caller = worker?.workflowGateway?.callers[0]; if (!caller) throw new Error('Missing neutral caller');
  Reflect.set(caller, 'requiredAt', 'deferred-unknown');
  expect(() => compileLocalRuntimeWorkloadContributions(input)).toThrow(/ARTIFACT_INVALID/u);
});
