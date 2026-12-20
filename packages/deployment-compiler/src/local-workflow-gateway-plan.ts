import { assertLocalRuntimeProcessReadinessAcyclic } from './local-runtime-process-readiness.js';
import type { ApplicationGraph, ApplicationImplementationPlan } from '@archimancy/core';
import { digestApplicationDeploymentValue, sha256Hex } from '@archimancy/deployment-contract';
import type { ApplicationLocalRuntimeWorkloadContract, ApplicationRuntimeArtifact, LocalSupervisorBinding, LocalSupervisorDiagnostic, LocalSupervisorEnvironment, LocalSupervisorEnvironmentSegment, LocalSupervisorResource } from '@archimancy/deployment-contract';

/** Bind compiled caller identities to exact local processes; never distribute an ambient caller credential. */
export function wireLocalWorkflowGateways(
  resources: LocalSupervisorResource[], bindings: LocalSupervisorBinding[], artifacts: readonly ApplicationRuntimeArtifact[], diagnostics: LocalSupervisorDiagnostic[],
): void {
  const callerIdentities = new Map<string, string>();
  const identityOwners = new Map<string, string>();
  const endpointMaps = new Map<string, { endpoint: string; binding: string }[]>();
  const fail = (nodeId: string, message: string) => diagnostics.push({ severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', subjectId: nodeId, message });
  const extend = (id: string, environment: readonly LocalSupervisorEnvironment[]) => {
    const index = resources.findIndex((resource) => resource.id === id);
    const resource = resources[index];
    if (resource?.kind !== 'process') throw new Error(`Local workflow process ${id} is missing.`);
    const names = new Set(environment.map(({ name }) => name));
    resources[index] = { ...resource, environment: [...resource.environment.filter(({ name }) => !names.has(name)), ...environment] };
  };
  for (const artifact of artifacts) {
    const authority = artifact.workflowGateway;
    if (!authority) continue;
    const workerId = `runtime:${artifact.role}:${artifact.nodeId}`;
    const port = `port:${workerId}:workflow-gateway`;
    const endpoint = `endpoint:${workerId}:workflow-gateway`;
    bindings.push({ id: port, owner: workerId, kind: 'port', sensitivity: 'public' }, { id: endpoint, owner: workerId, kind: 'endpoint', sensitivity: 'public' });
    const credentials: LocalSupervisorEnvironmentSegment[] = [{ kind: 'literal', value: '[' }];
    for (const [index, caller] of authority.callers.entries()) {
      const process = resources.find((resource) => resource.kind === 'process' && resource.provenance.graphNodeId === caller.nodeId);
      if (!process || process.kind !== 'process') {
        fail(caller.nodeId, 'Workflow caller requires an explicit independently credentialed local process; operator capability routing is not yet qualified.');
        continue;
      }
      const previous = callerIdentities.get(process.id);
      const previousOwner = identityOwners.get(caller.identity);
      if (previousOwner && previousOwner !== process.id) {
        fail(caller.nodeId, 'One workflow caller identity cannot be shared by different local processes.');
        continue;
      }
      if (previous && previous !== caller.identity) {
        fail(caller.nodeId, 'One local process cannot receive multiple workflow caller identities.');
        continue;
      }
      callerIdentities.set(process.id, caller.identity);
      identityOwners.set(caller.identity, process.id);
      const credential = `credential:workflow-caller:${sha256Hex(caller.identity)}`;
      if (!bindings.some(({ id }) => id === credential)) bindings.push({ id: credential, owner: 'authority:framework-credentials', kind: 'credential', sensitivity: 'sensitive' });
      extend(process.id, [{ name: 'ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN', binding: credential }]);
      credentials.push({ kind: 'literal', value: `${index ? ',' : ''}{"caller":${JSON.stringify(caller.identity)},"token":"` }, { kind: 'binding', binding: credential }, { kind: 'literal', value: '"}' });
      const routes = endpointMaps.get(process.id) ?? [];
      routes.push({ endpoint: authority.endpoint, binding: endpoint });
      endpointMaps.set(process.id, routes);
    }
    credentials.push({ kind: 'literal', value: ']' });
    extend(workerId, [
      { name: 'ARCHIMANCY_LOCAL_WORKFLOW_CALLERS', template: credentials },
      { name: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN', binding: 'credential:framework:local-resource' },
      { name: 'ARCHIMANCY_LOCAL_RESOURCE_URL', binding: 'endpoint:runtime:local-resource-authority:http' },
      { name: 'ARCHIMANCY_WORKFLOW_NAMESPACE', binding: `literal:${authority.namespace}` },
      { name: 'ARCHIMANCY_WORKFLOW_POD_NAME', binding: `literal:${workerId}` },
      { name: 'ARCHIMANCY_WORKFLOW_GATEWAY_PORT', binding: port },
    ]);
  }
  for (const [processId, routes] of endpointMaps) {
    const template: LocalSupervisorEnvironmentSegment[] = [{ kind: 'literal', value: '{' }];
    for (const [index, route] of routes.entries()) template.push({ kind: 'literal', value: `${index ? ',' : ''}${JSON.stringify(route.endpoint)}:"` }, { kind: 'binding', binding: route.binding }, { kind: 'literal', value: '"' });
    template.push({ kind: 'literal', value: '}' });
    extend(processId, [{ name: 'ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS', template }]);
  }
}

export interface NativeLocalWorkflowGatewayInput {
  readonly authority: { readonly source: string; readonly digest: `sha256:${string}`; readonly port: number; readonly statePath: string };
  readonly gateways: readonly { readonly artifactId: string; readonly port: number }[];
}

/** Pure closure of compiler-authored callers over the existing API-owned process resource. */
export function nativeLocalWorkflowGatewayClosure(input: {
  readonly graph: ApplicationGraph;
  readonly plan: ApplicationImplementationPlan;
  readonly processes: readonly ApplicationLocalRuntimeWorkloadContract['processes'][number][];
  readonly executable: string; readonly cwd: string; readonly ports: readonly number[];
  readonly input?: NativeLocalWorkflowGatewayInput;
}) {
  type Contract = ApplicationLocalRuntimeWorkloadContract;
  const owners = input.processes.filter(process => process.artifact.workflowGateway);
  if (!owners.length) {
    if (input.input) throw new Error('LOCAL_WORKFLOW_GATEWAY_ALLOCATION_UNUSED');
    return undefined;
  }
  const selected = input.plan.implementations.filter(value => value.identity.provider.package === '@archimancy/archimancy'
    && value.identity.provider.export === 'WorkflowGateway.local' && value.identity.provider.version === '0.1.0');
  const providers = input.graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'WorkflowGateway'
    && !['application-provider-selection', 'unresolved-profile-implementation', 'target-selected'].includes(node.implementation));
  const provider = providers[0];
  const binding = provider?.kind === 'provider' && provider.config?.assemblyBinding;
  if (selected.length !== 1 || providers.length !== 1 || provider?.kind !== 'provider'
    || provider.implementation !== 'local-workflow-gateway' || provider.config?.kind !== provider.implementation
    || !binding || typeof binding !== 'object' || Array.isArray(binding)
    || Reflect.get(binding, 'implementationId') !== selected[0]?.id || !input.input) throw new Error('LOCAL_WORKFLOW_GATEWAY_BINDING_UNRESOLVED');
  const allocations = input.input;
  const ports = [...input.ports, allocations.authority.port, ...allocations.gateways.map(value => value.port)];
  if (new Set(ports).size !== ports.length || ports.some(port => !Number.isSafeInteger(port) || port < 1 || port > 65535)
    || allocations.gateways.length !== owners.length
    || new Set(allocations.gateways.map(value => value.artifactId)).size !== owners.length
    || !allocations.authority.source.startsWith('/') || /[\0\r\n]/u.test(allocations.authority.source)
    || !/^sha256:[a-f0-9]{64}$/u.test(allocations.authority.digest)) throw new Error('LOCAL_WORKFLOW_GATEWAY_ALLOCATION_INVALID');
  const authorityId = 'runtime:framework:local-resource-authority';
  if (input.processes.some(value => value.nodeId === authorityId)) throw new Error('LOCAL_WORKFLOW_GATEWAY_IDENTITY_COLLISION');
  const identities = new Map<string, string>();
  const physicalIdentities = new Map<string, string>();
  const endpoints = new Set<string>();
  const workflowGateways: NonNullable<Contract['workflowGateways']>[number][] = owners.map(process => {
    const authority = process.artifact.workflowGateway;
    const allocation = allocations.gateways.find(value => value.artifactId === process.nodeId.slice('runtime:'.length));
    if (!authority || !allocation || process.artifact.role !== 'workflow' || !authority.callers.length
      || !authority.namespace.trim() || /[\0\r\n]/u.test(authority.namespace)
      || authority.namespace.includes('${') || endpoints.has(authority.endpoint)) throw new Error('LOCAL_WORKFLOW_GATEWAY_AUTHORITY_INVALID');
    endpoints.add(authority.endpoint);
    const callers = authority.callers.map(caller => {
      const processes = input.processes.filter(candidate => candidate.artifact.nodeId === caller.nodeId
        || candidate.artifact.executionNodeIds?.includes(caller.nodeId));
      if (processes.length !== 1 || !processes[0] || !/^system:serviceaccount:[^:\s]+:[^:\s]+$/u.test(caller.identity)) {
        throw new Error('LOCAL_WORKFLOW_GATEWAY_CALLER_UNRESOLVED');
      }
      const callerProcess = processes[0];
      const previous = identities.get(callerProcess.nodeId), owner = physicalIdentities.get(caller.identity);
      if ((previous && previous !== caller.identity) || (owner && owner !== callerProcess.nodeId)
        || callerProcess.nodeId === process.nodeId) throw new Error('LOCAL_WORKFLOW_GATEWAY_CALLER_AMBIGUOUS');
      identities.set(callerProcess.nodeId, caller.identity); physicalIdentities.set(caller.identity, callerProcess.nodeId);
      return { workloadIdentity: callerProcess.nodeId, identity: caller.identity, ...(caller.requiredAt ? { requiredAt: caller.requiredAt } : {}) };
    });
    if (new Set(callers.map(caller => caller.workloadIdentity)).size !== callers.length) throw new Error('LOCAL_WORKFLOW_GATEWAY_CALLER_AMBIGUOUS');
    return { workloadIdentity: process.nodeId, endpoint: authority.endpoint, namespace: authority.namespace,
      localEndpoint: `http://127.0.0.1:${allocation.port}`, callers };
  });
  const statePath = allocations.authority.statePath;
  if (!statePath.startsWith('/') || statePath.includes('..') || /[\0\r\n]/u.test(statePath)) throw new Error('LOCAL_WORKFLOW_GATEWAY_AUTHORITY_STATE_INVALID');
  const localResourceAuthority = { workloadIdentity: authorityId, statePath };
  const authorityOrigin = `http://127.0.0.1:${allocations.authority.port}`;
  const authorityArtifact: ApplicationRuntimeArtifact = { nodeId: 'framework.localResources', name: 'local-resource-authority',
    role: 'http', source: allocations.authority.source, digest: allocations.authority.digest,
    readiness: { path: '/healthz', port: allocations.authority.port },
    frameworkCredentials: [{ kind: 'local-resource', environmentName: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN' }] };
  const authorityNames = ['PORT', 'ARCHIMANCY_HTTP_PORT', 'ARCHIMANCY_HEALTH_PORT', 'ARCHIMANCY_PROFILE_VARIANT',
    'ARCHIMANCY_LOCAL_RESOURCE_TOKEN', 'ARCHIMANCY_LOCAL_RESOURCE_STATE_PATH', 'ARCHIMANCY_LOCAL_OPERATOR_ARTIFACTS'].sort();
  const authorityProps = { executable: input.executable, args: [authorityArtifact.source], cwd: input.cwd,
    configurationDigest: digestApplicationDeploymentValue({ authorityArtifact, statePath, authorityOrigin }),
    environmentNames: authorityNames, sensitiveEnvironmentNames: ['ARCHIMANCY_LOCAL_RESOURCE_TOKEN'],
    healthUrl: `${authorityOrigin}/healthz`, startupTimeoutMs: 30_000,
    // typecast: Fixed descriptor discriminants preserve the portable contract after selected contribution validation.
    readinessChecks: [{ url: `${authorityOrigin}/healthz`, bearerEnvironmentName: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN', tokenFormat: 'literal' as const }],
    sourceArtifact: { path: authorityArtifact.source, digest: authorityArtifact.digest } };
  const processes: Contract['processes'][number][] = [{ nodeId: authorityId, artifact: authorityArtifact,
    dependencyNodeIds: [], props: authorityProps }];
  for (const process of input.processes) {
    const owned = workflowGateways.find(gateway => gateway.workloadIdentity === process.nodeId);
    const called = workflowGateways.filter(gateway => gateway.callers.some(caller => caller.workloadIdentity === process.nodeId));
    if (!owned && !called.length) { processes.push(process); continue; }
    const names = [...process.props.environmentNames], sensitive = [...process.props.sensitiveEnvironmentNames];
    const reserve = (name: string, secret = false) => {
      if (names.includes(name)) throw new Error('LOCAL_WORKFLOW_GATEWAY_ENVIRONMENT_CONFLICT');
      names.push(name); if (secret) sensitive.push(name);
    };
    const frameworkCredentials = [...(process.artifact.frameworkCredentials ?? [])];
    if (owned) {
      reserve('ARCHIMANCY_LOCAL_WORKFLOW_CALLERS', true);
      const resourceCredential = frameworkCredentials.find(value => value.environmentName === 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN');
      if (resourceCredential) {
        if (resourceCredential.kind !== 'local-resource' || !sensitive.includes(resourceCredential.environmentName)) throw new Error('LOCAL_WORKFLOW_GATEWAY_ENVIRONMENT_CONFLICT');
      } else {
        reserve('ARCHIMANCY_LOCAL_RESOURCE_TOKEN', true);
        frameworkCredentials.push({ kind: 'local-resource', environmentName: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN' });
      }
      for (const name of ['ARCHIMANCY_LOCAL_RESOURCE_URL', 'ARCHIMANCY_WORKFLOW_NAMESPACE', 'ARCHIMANCY_WORKFLOW_POD_NAME', 'ARCHIMANCY_WORKFLOW_GATEWAY_PORT']) reserve(name);
    }
    if (called.length) { reserve('ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN', true); reserve('ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS'); }
    const dependencyNodeIds = [...new Set([...process.dependencyNodeIds, ...(owned ? [authorityId] : []), ...called.filter(gateway => gateway.callers.some(caller => caller.workloadIdentity === process.nodeId
      && caller.requiredAt !== 'invocation')).map(gateway => gateway.workloadIdentity)])].sort();
    const readinessChecks = [...(process.props.readinessChecks ?? []), ...(owned ? [{ url: `${authorityOrigin}/healthz`,
      // typecast: Fixed descriptor discriminants preserve the portable contract after selected contribution validation.
      bearerEnvironmentName: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN', tokenFormat: 'literal' as const },
      // typecast: Validated literal process and caller descriptors preserve the portable contract discriminants.
      { url: `${owned.localEndpoint}/readyz`, bearerEnvironmentName: 'ARCHIMANCY_LOCAL_WORKFLOW_CALLERS', tokenFormat: 'workflow-callers' as const }] : [])];
    const artifact = { ...process.artifact, frameworkCredentials };
    const props = { ...process.props, environmentNames: names.sort(), sensitiveEnvironmentNames: sensitive.sort(), readinessChecks,
      configurationDigest: digestApplicationDeploymentValue({ original: process.props.configurationDigest,
        artifact, workflowGateways, localResourceAuthority, dependencyNodeIds }) };
    processes.push({ ...process, artifact, props, dependencyNodeIds });
  }
  assertLocalRuntimeProcessReadinessAcyclic(processes, 'LOCAL_WORKFLOW_GATEWAY_DEPENDENCY_CYCLE');
  return { processes, workflowGateways, localResourceAuthority };
}
