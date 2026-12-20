// typecast-file-boundary: Provider profile records are validated as bounded JSON before local target selection.

import {
  type ApplicationGraph,
  type ApplicationGraphNode,
  type ApplicationPlan,
  type ApplicationProviderNode,
  applicationCanonicalIdentity,
  applicationScheduleControlIdentity,
  applicationTargetIdentity,
  applicationTransactionalDatabaseNodeId,
  type JsonObject,
  sameApplicationTransactionalDatabase,
  sourceProvenance,
} from '@archimancy/core';
import type {
  ApplicationAwsDeploymentPlan,
  ApplicationAwsPlanResource,
  ApplicationDeploymentGraph,
  ApplicationDeploymentNode,
  ApplicationFrameworkCredentialDependency,
  ApplicationRuntimeArtifact,
  LocalSupervisorBinding,
  LocalSupervisorContainer,
  LocalSupervisorDiagnostic,
  LocalSupervisorEnvironmentSegment,
  LocalSupervisorPlan,
  LocalSupervisorProcess,
  LocalSupervisorResource,
  LocalSupervisorTarget,
} from '@archimancy/deployment-contract';
import { applicationRuntimeEndpointEnvironmentName, sha256Hex } from '@archimancy/deployment-contract';
import { applicationObjectStorageEnvironment } from './application-object-storage-environment.js';
import { compileApplicationPlan } from './application-plan.js';
import { compileApplicationAwsDeploymentPlan } from './aws-deployment-plan.js';
import { wireLocalWorkflowGateways } from './local-workflow-gateway-plan.js';
import { applicationProviderGuaranteesForGraph, assertApplicationScheduleProviderCompatibility } from './provider-guarantees.js';
import { resolveApplicationProviderForTarget } from './providers.js';
import { compileApplicationRuntimeAccessPlan } from './runtime-access-plan.js';
import type { ApplicationGeneratedSecretRequirement } from './types.js';
import { applicationWorkloadDependencyNodeIds, applicationWorkloadProviderNodeIds } from './workload-provider-references.js';

export interface CompileLocalSupervisorPlanRequest {
  readonly graph: ApplicationGraph;
  readonly target: LocalSupervisorTarget;
  readonly profile: string;
  readonly projectDigest: string;
  readonly projectDirectory?: string;
  readonly installationSpec?: JsonObject;
  /**
   * Compiler-derived credential requirements shared with production targets.
   * Local planning consumes only hostEnvironment sources and never their values.
   */
  readonly generatedSecrets?: readonly ApplicationGeneratedSecretRequirement[];
  readonly webCommand?: { readonly command: string; readonly args: readonly string[] };
  /** Compiler-emitted Node entrypoints that run the graph's background boundaries locally. */
  readonly runtimeArtifacts?: readonly ApplicationLocalRuntimeArtifact[];
  /** Compiler-authored exact framework credentials for the application web host. */
  readonly applicationHostFrameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
  /** Resolved package entrypoint used for the local CRD/operator authority process. */
  readonly localResourceAuthorityModule?: string;
  /** Explicit trust grant required for MiniStack's real RDS/ECS/ElastiCache data planes. */
  readonly allowDockerSocket?: boolean;
}

export type ApplicationLocalRuntimeArtifact = ApplicationRuntimeArtifact;

export function compileLocalSupervisorPlan(request: CompileLocalSupervisorPlanRequest): LocalSupervisorPlan {
	assertApplicationScheduleProviderCompatibility({
		graph: request.graph,
		target: request.target,
		...(request.profile ? { profile: request.profile } : {}),
	});
  const resources: LocalSupervisorResource[] = [];
  const bindings: LocalSupervisorBinding[] = [];
  for (const artifact of request.runtimeArtifacts ?? []) for (const endpoint of artifact.runtimeEndpoints ?? []) {
    if (endpoint.requiredAt !== undefined && endpoint.requiredAt !== 'startup' && endpoint.requiredAt !== 'invocation') {
      throw new Error('LOCAL_RUNTIME_ENDPOINT_PHASE_INVALID');
    }
  }
  const diagnostics: LocalSupervisorDiagnostic[] = [];
  const containers: string[] = [];
  const selectedProvidersById = new Map<string, ApplicationProviderNode>();
  const ministack = miniStackResource(request);
  resources.push(ministack.resource);
  containers.push(ministack.resource.id);
  bindings.push(...ministack.bindings);
  const awsPlan = compileApplicationAwsDeploymentPlan({
    graph: request.graph,
    environment: request.profile,
    profile: request.profile,
    region: 'us-east-1',
    accountId: '000000000001',
    target: 'aws-local',
    includeApplicationHosts: false,
    ...(request.projectDirectory ? { workspaceRoot: request.projectDirectory } : {}),
  });
  const runtimeOutputResourceIds = new Set([
    ...awsPlan.resources.filter(({ semanticNodeId }) => semanticNodeId).map(({ id }) => id),
    'framework.kinesis-checkpoints',
    'scheduler.admission',
    'scheduler.dead-letter',
    'scheduler.execution-role',
    'scheduler.group',
  ]);
  for (const resource of awsPlan.resources.filter(({ id }) => runtimeOutputResourceIds.has(id))) {
    for (const output of resource.outputs) {
      bindings.push({
        id: awsLocalOutputBindingId(resource.id, output.name),
        owner: ministack.resource.id,
        kind: 'targetOutput',
        sensitivity: output.sensitivity,
      });
    }
  }
  for (const binding of awsPlan.runtimeBindings) {
    bindings.push({ id: awsLocalRuntimeBindingId(binding.id), owner: ministack.resource.id, kind: 'targetOutput', sensitivity: 'sensitive' });
  }
  if (!request.allowDockerSocket && request.graph.nodes.some((node) => node.kind === 'provider' && ['TransactionalDatabase', 'IndexStore'].includes(node.interface))) {
    diagnostics.push({
      severity: 'error',
      code: 'LOCAL_TARGET_INCOMPATIBLE',
      message: 'aws-local selected a real database/cache data plane. Re-run with --allow-docker-socket after reviewing the host-access grant; Archimancy will not mount /var/run/docker.sock implicitly.',
      subjectId: 'target:ministack',
    });
  }

  for (const source of request.graph.nodes) {
    if (source.kind !== 'provider') continue;
    const provider = selectedProvider(source, request, diagnostics);
    if (!provider) continue;
    selectedProvidersById.set(provider.id, provider);
  }
  const selectedProviders: ApplicationProviderNode[] = [];
  for (const provider of selectedProvidersById.values()) {
    const authority = localPhysicalProviderAuthority(provider, selectedProvidersById);
    if (selectedProviders.some(({ id }) => id === authority.id)) continue;
    selectedProviders.push(authority);
    const lowered = localProviderResource(authority);
    if (lowered.diagnostic) diagnostics.push(lowered.diagnostic);
    const loweredResources = lowered.resources ?? (lowered.resource ? [lowered.resource] : []);
    if (loweredResources.length === 0) continue;
    resources.push(...loweredResources);
    containers.push(...loweredResources.filter(({ kind }) => kind === 'container').map(({ id: resourceId }) => resourceId));
    bindings.push(...lowered.bindings);
  }

  const hostEnvironmentCredentials = localHostEnvironmentCredentialAuthority(
    request.generatedSecrets ?? [],
  );
  if (hostEnvironmentCredentials) {
    resources.push(hostEnvironmentCredentials.resource);
    bindings.push(...hostEnvironmentCredentials.bindings);
  }

  const frameworkCredentials = localFrameworkCredentialAuthority(
    request.runtimeArtifacts ?? [],
    request.applicationHostFrameworkCredentials,
  );
  if (frameworkCredentials) {
    resources.push(frameworkCredentials.resource);
    bindings.push(...frameworkCredentials.bindings);
  }
  const operatorArtifacts = (request.runtimeArtifacts ?? []).filter((artifact) => artifact.role === 'operator');
  const needsLocalResourceAuthority = operatorArtifacts.length > 0 || (request.runtimeArtifacts ?? []).some((artifact) => artifact.workflowGateway);
  if (needsLocalResourceAuthority) {
    const authorityId = 'runtime:local-resource-authority';
    const portBinding = `port:${authorityId}:http`;
    const endpointBinding = `endpoint:${authorityId}:http`;
    if (!request.localResourceAuthorityModule) {
      diagnostics.push({ severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', message: 'Local CRD models require the @archimancy/server local resource authority entrypoint.', subjectId: authorityId });
    } else {
      resources.push({
        id: authorityId,
        kind: 'process',
        command: 'node',
        args: [request.localResourceAuthorityModule],
        cwd: request.projectDirectory ?? '.',
        environment: [
          { name: 'PORT', binding: portBinding },
          { name: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN', binding: 'credential:framework:local-resource' },
          { name: 'ARCHIMANCY_LOCAL_RESOURCE_STATE_PATH', binding: `literal:${request.projectDirectory ?? '.'}/.archimancy/state/${request.profile}/resources.json` },
          { name: 'ARCHIMANCY_LOCAL_OPERATOR_ARTIFACTS', binding: `literal:${stableJson(operatorArtifacts.map(({ name, manifest, source, digest }) => ({ name, manifest, source, digest })))}` },
        ],
        watch: [],
        reloadGroup: authorityId,
        dependsOn: [...containers],
        lifecycle: { ownership: 'application', retention: 'retained' },
        health: { kind: 'tcp', portBinding, timeoutMs: 30_000 },
        provenance: { graphNodeId: 'framework.localResources', source: request.localResourceAuthorityModule },
      });
      bindings.push(
        { id: portBinding, owner: authorityId, kind: 'port', sensitivity: 'public' },
        { id: endpointBinding, owner: authorityId, kind: 'endpoint', sensitivity: 'public' },
      );
    }
  }
  const localRuntimeDependencies = needsLocalResourceAuthority && request.localResourceAuthorityModule
    ? ['runtime:local-resource-authority']
    : [];
  const executableArtifacts = (request.runtimeArtifacts ?? []).filter(({ role }) => role !== 'operator');
  const localApplicationHostId = selectedProviders.find(({ interface: providerInterface }) => providerInterface === 'ApplicationHost')?.id
    ?? request.graph.nodes.find(({ kind }) => kind === 'server')?.id;
  const runtimeEndpointBindings = new Map<string, { readonly binding: string; readonly owner: string }>();
  for (const artifact of executableArtifacts) {
    const artifactId = `runtime:${artifact.role}:${artifact.nodeId}`;
    const binding = `endpoint:${artifactId}:http`;
    const existing = runtimeEndpointBindings.get(artifact.nodeId);
    if (existing) {
      diagnostics.push({
        severity: 'error',
        code: 'LOCAL_LIFECYCLE_COLLISION',
        message: `Local runtime node ${artifact.nodeId} is emitted by both ${existing.owner} and ${artifactId}; one semantic endpoint cannot have two owners.`,
        subjectId: artifact.nodeId,
      });
      continue;
    }
    runtimeEndpointBindings.set(artifact.nodeId, { binding, owner: artifactId });
    bindings.push(
      { id: `port:${artifactId}:http`, owner: artifactId, kind: 'port', sensitivity: 'public' },
      { id: binding, owner: artifactId, kind: 'endpoint', sensitivity: 'public' },
    );
  }
  for (const artifact of executableArtifacts) {
    if (artifact.role === 'operator') continue;
    const artifactId = `runtime:${artifact.role}:${artifact.nodeId}`;
    const semanticNode = request.graph.nodes.find(({ id }) => id === artifact.nodeId);
    const needsScheduleManagement = semanticNode?.kind === 'streamProcessor' && (semanticNode.applicationScheduleBindings?.length ?? 0) > 0;
    const scheduleManagement = needsScheduleManagement ? runtimeEndpointBindings.get(applicationScheduleControlIdentity(request.graph.metadata.name).nodeId) : undefined;
    if (needsScheduleManagement && !scheduleManagement) diagnostics.push({ severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', subjectId: artifact.nodeId, message: 'Local schedule mutation requires its compiled schedule-control runtime endpoint.' });
    const workloadProviders = localProvidersForWorkload(artifact.nodeId, request.graph, selectedProviders);
    const actorAccess = workloadProviders.some(({ interface: providerInterface }) => providerInterface === 'ActorRuntime');
    const startupActorAccess = actorAccess && !(artifact.runtimeEndpoints ?? []).some(endpoint => endpoint.nodeId === localApplicationHostId && endpoint.requiredAt === 'invocation');
    const runtimeEnvironment = localRuntimeEnvironment(
      request,
      workloadProviders,
      bindings,
      diagnostics,
      artifact.frameworkCredentials ?? [],
      undefined,
      artifact.nodeId,
    );
    const portBinding = `port:${artifactId}:http`;
    const process: LocalSupervisorProcess = {
      id: artifactId,
      kind: 'process',
      command: 'node',
      args: [artifact.source],
      cwd: request.projectDirectory ?? '.',
      environment: [
        ...runtimeEnvironment,
        ...(scheduleManagement ? [{ name: 'ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT', binding: scheduleManagement.binding }] : []),
        ...awsLocalRuntimeEnvironment(awsPlan, artifact.nodeId, {
          providerNodeIds: workloadProviders.map(({ id }) => id),
          ...((artifact.role === 'processor' || artifact.role === 'lakehouse') ? { eventConsumer: artifact.name } : {}),
        }),
        ...(artifact.runtimeEndpoints ?? []).flatMap((endpoint) => {
          const receiver = runtimeEndpointBindings.get(endpoint.nodeId);
          if (!receiver) {
            diagnostics.push({
              severity: 'error',
              code: 'LOCAL_PROVIDER_UNRESOLVED',
              message: `Runtime ${artifactId} requires generated endpoint ${endpoint.nodeId}, but that receiver has no local runtime artifact.`,
              subjectId: artifact.nodeId,
            });
            return [];
          }
          return [{ name: endpoint.environmentName, binding: receiver.binding }];
        }),
        { name: 'ARCHIMANCY_DEPLOYMENT_TARGET', binding: `literal:${request.target}` },
        { name: 'PORT', binding: portBinding },
        { name: 'ARCHIMANCY_HTTP_PORT', binding: portBinding },
        { name: 'ARCHIMANCY_HEALTH_PORT', binding: portBinding },
        ...(actorAccess && localApplicationHostId ? [{ name: 'ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT', binding: `endpoint:${localApplicationHostId}:http` }] : []),
      ],
      watch: [],
      reloadGroup: artifactId,
      dependsOn: [
        ...containers,
        ...(scheduleManagement ? [scheduleManagement.owner] : []),
        ...localRuntimeDependencies,
        ...(startupActorAccess && localApplicationHostId ? [`process:${localApplicationHostId}`] : []),
        ...(artifact.runtimeEndpoints ?? []).flatMap((endpoint) => {
          const receiver = runtimeEndpointBindings.get(endpoint.nodeId);
          return receiver && receiver.owner !== artifactId && endpoint.requiredAt !== 'invocation' ? [receiver.owner] : [];
        }),
      ],
      lifecycle: { ownership: 'application', retention: 'ephemeral' },
      health: artifact.readiness
        ? { kind: 'http', path: artifact.readiness.path, portBinding, timeoutMs: 30_000 }
        : { kind: 'process', timeoutMs: 30_000 },
      provenance: { graphNodeId: artifact.nodeId, source: artifact.source },
    };
    resources.push(process);
  }

  const servers = request.graph.nodes.filter(({ kind }) => kind === 'server');
  const managedHosts = selectedProviders.filter(({ interface: providerInterface }) => providerInterface === 'ApplicationHost');
  // A managed ApplicationHost is the one public lifecycle owner. Individual
  // HTTP server nodes are compiler-owned runtime endpoints behind that host,
  // not additional copies of the web process. This mirrors AWS lowering and
  // permits an application to expose several typed HTTP boundaries.
  if (managedHosts.length === 0 && servers.length > 1) {
    diagnostics.push({
      severity: 'error',
      code: 'LOCAL_LIFECYCLE_COLLISION',
      message: `Local target currently requires one ApplicationHost process; found ${servers.length}.`,
    });
  }
  if (managedHosts.length > 1) {
    diagnostics.push({
      severity: 'error',
      code: 'LOCAL_LIFECYCLE_COLLISION',
      message: `Local target currently requires one ApplicationHost provider; found ${managedHosts.length}.`,
    });
  }
  const server = managedHosts.length === 0 ? servers[0] : undefined;
  const managedHost = managedHosts[0];
  if (server || managedHost) {
    const hostId = server?.id ?? managedHost!.id;
    // Endpoint addresses are allocated before startup. Receivers that use the
    // host's actor runtime must start after it, including indirect callers.
    // Keep their routing bindings, but do not make the host wait on them.
    const hostDependents = localResourcesDependingOn(resources, `process:${hostId}`);
    const workloadProviders = localProvidersForWorkload(hostId, request.graph, selectedProviders);
    const browserObjectProviderIds = new Set(managedHost
      ? request.graph.nodes
          .filter((node): node is Extract<ApplicationGraphNode, { kind: 'objectStore' }> => node.kind === 'objectStore'
            && node.browserAccess !== undefined
            && (node.browserAccess.upload !== 'none' || node.browserAccess.download !== 'none'))
          .map((node) => localProviderAuthorityId(node.provider.nodeId, request.graph))
      : []);
    if (browserObjectProviderIds.size > 1) {
      diagnostics.push({
        severity: 'error',
        code: 'LOCAL_PROVIDER_UNRESOLVED',
        subjectId: hostId,
        message: 'Local ApplicationHost browser object intents require one exact shared ObjectStorage provider.',
      });
    }
    const browserObjectProviderId = managedHost
      ? browserObjectProviderIds.size === 1 ? [...browserObjectProviderIds][0]! : null
      : undefined;
    const runtimeEnvironment = localRuntimeEnvironment(
      request,
      workloadProviders,
      bindings,
      diagnostics,
      [
        ...request.applicationHostFrameworkCredentials,
        ...(operatorArtifacts.length > 0
          ? [{ kind: 'local-resource' as const, environmentName: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN' }]
          : []),
      ],
      browserObjectProviderId,
      hostId,
    );
    const scheduleControl = runtimeEndpointBindings.get(applicationScheduleControlIdentity(request.graph.metadata.name).nodeId);
    const sourceFile = server?.sourceLocation?.file ?? managedHost?.sourceLocation?.file;
    const process: LocalSupervisorProcess = {
      id: `process:${hostId}`,
      kind: 'process',
      command: request.webCommand?.command ?? 'bun',
      args: request.webCommand?.args ?? (bindings.some(({ id }) => id.startsWith('aws-runtime:')) ? ['--preload', '@archimancy/runtime-aws/bootstrap', 'run', 'dev'] : ['run', 'dev']),
      cwd: request.projectDirectory ?? '.',
      environment: [
        ...runtimeEnvironment.filter(({ name }) => name !== 'HOST'),
        ...(scheduleControl ? [{ name: 'ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT', binding: scheduleControl.binding }] : []),
        ...awsLocalRuntimeEnvironment(awsPlan, hostId, {
          providerNodeIds: workloadProviders.map(({ id }) => id),
          scheduleAccess: request.graph.nodes.some(({ kind }) => kind === 'schedule'),
        }),
        ...executableArtifacts.flatMap((artifact) => {
          const node = request.graph.nodes.find(({ id }) => id === artifact.nodeId);
          if (artifact.role !== 'agent' && artifact.role !== 'http' && !(artifact.role === 'reactive' && node?.kind === 'gateway')) return [];
          const endpoint = runtimeEndpointBindings.get(artifact.nodeId);
          return endpoint ? [{ name: applicationRuntimeEndpointEnvironmentName(artifact.nodeId), binding: endpoint.binding }] : [];
        }),
        { name: 'ARCHIMANCY_DEPLOYMENT_TARGET', binding: `literal:${request.target}` },
        { name: 'ARCHIMANCY_APPLICATION_NAME', binding: `literal:${request.graph.metadata.name}` },
        { name: 'ARCHIMANCY_ENVIRONMENT_ID', binding: `literal:${request.profile}` },
        { name: 'ARCHIMANCY_ACTOR_STATE_PATH', binding: `literal:${request.projectDirectory ?? '.'}/.archimancy/state/${request.profile}/actors.json` },
        { name: 'HOST', binding: 'literal:127.0.0.1' },
        { name: 'PORT', binding: `port:${hostId}:http` },
        { name: 'ARCHIMANCY_LOCAL_URL', binding: `endpoint:${hostId}:http` },
      ],
      watch: ['src', 'package.json'],
      reloadGroup: hostId,
      dependsOn: [
        ...containers,
        ...localRuntimeDependencies,
        ...executableArtifacts.flatMap((artifact) => {
          const node = request.graph.nodes.find(({ id }) => id === artifact.nodeId);
          const runtimeId = `runtime:${artifact.role}:${artifact.nodeId}`;
          return !hostDependents.has(runtimeId) && (artifact.role === 'agent' || artifact.role === 'http' || (artifact.role === 'reactive' && node?.kind === 'gateway'))
            ? [runtimeId]
            : [];
        }),
      ],
      lifecycle: { ownership: 'application', retention: 'ephemeral' },
      // Local development may discover the authored graph (bounded at 120s)
      // and transform server modules before its first HTTP response. Keep a
      // finite cold-start allowance; a listening socket alone is not readiness.
      health: { kind: 'http', path: '/-/healthz', portBinding: `port:${hostId}:http`, timeoutMs: 180_000 },
      provenance: { graphNodeId: hostId, ...(sourceFile ? { source: sourceFile } : {}) },
    };
    resources.push(process);
    bindings.push(
      { id: `port:${hostId}:http`, owner: process.id, kind: 'port', sensitivity: 'public' },
      { id: `endpoint:${hostId}:http`, owner: process.id, kind: 'endpoint', sensitivity: 'public' },
    );
  }

  wireLocalWorkflowGateways(resources, bindings, request.runtimeArtifacts ?? [], diagnostics);

  return {
    apiVersion: 'archimancy.localSupervisor/v1alpha1',
    application: request.graph.metadata.name,
    target: request.target,
    profile: request.profile,
    projectDigest: request.projectDigest,
    resources,
    bindings,
    diagnostics,
  };
}

function localResourcesDependingOn(resources: readonly LocalSupervisorResource[], dependencyId: string): ReadonlySet<string> {
  const dependents = new Map<string, string[]>();
  for (const resource of resources) {
    for (const dependency of resource.dependsOn) {
      const ids = dependents.get(dependency) ?? [];
      ids.push(resource.id);
      dependents.set(dependency, ids);
    }
  }
  const visited = new Set<string>([dependencyId]);
  const queue = [dependencyId];
  for (const dependency of queue) {
    for (const id of dependents.get(dependency) ?? []) {
      if (visited.has(id)) continue;
      visited.add(id);
      queue.push(id);
    }
  }
  return visited;
}

export function awsLocalOutputBindingId(resourceId: string, outputName: string): string {
  return `aws-output:${resourceId}:${outputName}`;
}

export function awsLocalRuntimeBindingId(bindingId: string): string {
  return `aws-runtime:${bindingId}`;
}

export function awsLocalOutputEnvironmentName(bindingId: string): string {
  const match = /^aws-output:(.+):([^:]+)$/u.exec(bindingId);
  if (!match?.[1] || !match[2]) throw new Error(`Invalid AWS-local output binding ${bindingId}.`);
  const semantic = match[1].replace(/^provider\./u, '');
  return `ARCHIMANCY_${semantic.replace(/[^A-Za-z0-9]+/gu, '_').toUpperCase()}_${match[2].replace(/[^A-Za-z0-9]+/gu, '_').toUpperCase()}`;
}

export function compileLocalApplicationPlan(input: {
  readonly graph: ApplicationGraph;
  readonly supervisor: LocalSupervisorPlan;
  readonly workspaceRoot?: string;
}): ApplicationPlan {
  const runtimeAccess = compileApplicationRuntimeAccessPlan({
    graph: input.graph,
    target: input.supervisor.target,
    profile: input.supervisor.profile,
    ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
  });
  const sourceDigest = runtimeAccess.sourceGraphDigest;
  const connectionDigest = sha256(`${input.supervisor.target}\0${input.supervisor.projectDigest}`);
  const deploymentNodes = input.supervisor.resources.map((resource): ApplicationDeploymentNode => {
    const outputs = input.supervisor.bindings
      .filter(({ owner }) => owner === resource.id)
      .map((binding) => ({
        name: binding.id,
        type: binding.kind === 'credential' ? 'secretReference' as const : binding.kind === 'port' ? 'number' as const : 'string' as const,
        sensitivity: binding.sensitivity,
        persistence: binding.sensitivity === 'sensitive' ? 'redacted' as const : 'state' as const,
      }));
    return {
      id: resource.id,
      kind: 'externalProvider',
      contractVersion: 1,
      source: {
        semanticNodeId: resource.provenance.graphNodeId,
        ...(resource.provenance.source ? { file: resource.provenance.source } : {}),
      },
      provider: {
        interface: 'LocalSupervisor',
        implementation: resource.kind,
        version: 'v1alpha1',
      },
      scope: { connectionDigest },
      // Legacy supervisor effects are not Alchemy resources. The native plan
      // remains supervisor-owned until the accepted single-authority handoff.
      capabilities: { strategies: ['direct'], alchemy: false },
      configurationDigest: sha256(stableJson(resource)),
      inputs: {},
      outputs,
      lifecycle: {
        ownership: resource.lifecycle.ownership,
        deletion: resource.lifecycle.retention === 'retained' ? 'retain' : resource.lifecycle.ownership === 'external' ? 'none' : 'delete',
        adoption: resource.lifecycle.ownership === 'external' ? 'externalOnly' : 'createOrAdoptExact',
      },
      spec: {
        resourceType: `local:${resource.kind}`,
        controller: 'local-supervisor',
        configuration: {
          health: resource.health.kind,
          retention: resource.lifecycle.retention,
        },
      },
    };
  });
  const deploymentEdges = input.supervisor.resources.flatMap((resource) =>
    resource.dependsOn.map((dependency) => ({
      from: resource.id,
      to: dependency,
      relationship: 'requiresReady' as const,
    })),
  );
  const deployment: ApplicationDeploymentGraph = {
    apiVersion: 'archimancy.deploymentGraph/v1alpha1',
    kind: 'ApplicationDeploymentGraph',
    metadata: {
      identity: {
        connection: { provider: input.supervisor.target, cluster: 'local', digest: connectionDigest },
        application: input.graph.metadata.name,
        controlPlaneNamespace: 'local',
        instance: input.graph.metadata.name,
        profile: input.supervisor.profile,
      },
      mode: 'fresh',
      strategy: 'direct',
      sourceGraphDigest: sourceDigest,
      compilerVersion: '0.8.0',
    },
    runtimeAccess,
    nodes: deploymentNodes,
    edges: deploymentEdges,
  };
  const application = applicationCanonicalIdentity({ application: input.graph.metadata.name, kind: 'application', semanticKey: input.graph.metadata.name });
  const target = applicationTargetIdentity({
    application: input.graph.metadata.name,
    target: input.supervisor.target,
    connectionDigest,
    instance: input.graph.metadata.name,
    parentId: application.id,
  });
  const provenance = sourceProvenance({ origin: 'provider-plan', generatedBy: 'local-supervisor/v1alpha1', symbol: input.graph.metadata.name });
  return compileApplicationPlan({
    graph: input.graph,
    deployment,
    target: input.supervisor.target,
    lifecycleAuthority: 'local-supervisor',
    generatedAt: new Date(0).toISOString(),
    providerGuarantees: applicationProviderGuaranteesForGraph({ graph: input.graph, target: input.supervisor.target, profile: input.supervisor.profile }),
    nativePlans: [{
      apiVersion: 'archimancy.nativePlan/v1alpha1',
      id: `native-plan:local-supervisor:${target.id}`,
      authority: 'local-supervisor',
      adapterVersion: 'v1alpha1',
      target: target.id,
      contentDigest: sha256(stableJson(input.supervisor)),
      resourceIds: input.supervisor.resources.map(({ id }) => id).sort(),
      actions: ['create'],
      provenance: [provenance],
      summary: {
        resourceCount: input.supervisor.resources.length,
        processCount: input.supervisor.resources.filter(({ kind }) => kind === 'process').length,
        containerCount: input.supervisor.resources.filter(({ kind }) => kind === 'container').length,
        target: input.supervisor.target,
      },
    }],
    ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
  });
}

function selectedProvider(
  provider: ApplicationProviderNode,
  request: CompileLocalSupervisorPlanRequest,
  diagnostics: LocalSupervisorDiagnostic[],
): ApplicationProviderNode | undefined {
  try {
    return resolveApplicationProviderForTarget(provider, {
      graph: request.graph,
      target: request.target,
      connection: {
        provider: request.target,
        cluster: request.target,
        digest: `sha256:${'0'.repeat(64)}`,
      },
      instance: request.profile,
      profile: request.profile,
      strategy: 'direct',
      installationSpec: request.installationSpec ?? {},
    });
  } catch (cause) {
    diagnostics.push({
      severity: 'error',
      code: 'LOCAL_PROVIDER_UNRESOLVED',
      message: cause instanceof Error
        ? cause.message
        : `Provider ${provider.id} could not be resolved for ${request.target}/${request.profile}.`,
      subjectId: provider.id,
    });
    return undefined;
  }
}

function localProviderAuthorityId(providerId: string, graph: ApplicationGraph): string {
  const providers = new Map(graph.nodes
    .filter((node): node is ApplicationProviderNode => node.kind === 'provider')
    .map((provider) => [provider.id, provider]));
  let current = providers.get(providerId);
  if (!current) return providerId;
  const visited = new Set<string>();
  while (typeof current.config?.aliasOf === 'string' && current.config.aliasOf.trim()) {
    if (visited.has(current.id)) throw new Error(`Application provider alias cycle includes ${current.id}.`);
    visited.add(current.id);
    const target = providers.get(current.config.aliasOf);
    if (!target) throw new Error(`Application provider ${current.id} aliases missing provider ${current.config.aliasOf}.`);
    if (target.interface !== current.interface) {
      throw new Error(`Application provider ${current.id} cannot alias ${target.id}: provider interfaces differ (${current.interface} vs ${target.interface}).`);
    }
    current = target;
  }
  return current.id;
}

function localPhysicalProviderAuthority(
  provider: ApplicationProviderNode,
  providers: ReadonlyMap<string, ApplicationProviderNode>,
): ApplicationProviderNode {
  let current = provider;
  const visited = new Set<string>();
  while (typeof current.config?.aliasOf === 'string' && current.config.aliasOf.trim()) {
    if (visited.has(current.id)) throw new Error(`Application provider alias cycle includes ${current.id}.`);
    visited.add(current.id);
    const target = providers.get(current.config.aliasOf);
    if (!target) throw new Error(`Application provider ${current.id} aliases missing provider ${current.config.aliasOf}.`);
    if (target.interface !== provider.interface || target.implementation !== provider.implementation) {
      throw new Error(`Application provider ${provider.id} cannot share ${target.id}: physical provider implementations differ.`);
    }
    current = target;
  }
  if (current.id !== provider.id
    && stableJson(localPhysicalProviderConfiguration(current)) !== stableJson(localPhysicalProviderConfiguration(provider))) {
    throw new Error(`Application provider ${provider.id} aliases ${current.id}, but their physical local provider plans differ.`);
  }
  return current;
}

function localPhysicalProviderConfiguration(provider: ApplicationProviderNode): JsonObject {
  const {
    bindingKind: _bindingKind,
    qualification: _qualification,
    aliasOf: _aliasOf,
    callableRuntime: _callableRuntime,
    selectedPrivateRuntime: _selectedPrivateRuntime,
    ...configuration
  } = provider.config ?? {};
  return configuration;
}

function localProviderResource(
  provider: ApplicationProviderNode,
): { readonly resource?: LocalSupervisorResource; readonly resources?: readonly LocalSupervisorResource[]; readonly bindings: readonly LocalSupervisorBinding[]; readonly diagnostic?: LocalSupervisorDiagnostic } {
  const id = `provider:${provider.id}`;
  const common = {
    id,
    dependsOn: [] as const,
    lifecycle: { ownership: 'application' as const, retention: 'retained' as const },
    provenance: { graphNodeId: provider.id, ...(provider.sourceLocation ? { source: provider.sourceLocation.file } : {}) },
  };
  const credential = (name: string): LocalSupervisorBinding => ({ id: `credential:${provider.id}:${name}`, owner: id, kind: 'credential', sensitivity: 'sensitive' });
  const endpoint = (name: string, format: LocalSupervisorBinding['format'] = 'url'): LocalSupervisorBinding => ({ id: `endpoint:${provider.id}:${name}`, owner: id, kind: 'endpoint', sensitivity: 'public', value: `archimancy-local://${provider.id}/${name}`, format });
  const container = (input: Omit<LocalSupervisorContainer, keyof typeof common | 'id' | 'kind' | 'dependsOn' | 'lifecycle' | 'provenance'>): LocalSupervisorContainer => ({ ...common, kind: 'container', ...input });

  if (provider.config?.selectedPrivateRuntime) {
    return { bindings: [], diagnostic: { severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', subjectId: provider.id,
      message: `Selected private provider ${provider.id} has no aws-local credential, configuration and PostgreSQL projection; its managed runtime is qualified only for Kubernetes.` } };
  }

  // aws-local exercises the AWS target adapters against MiniStack. It must
  // not quietly replace those providers with ordinary local containers.
  if (awsCompatibleInterface(provider.interface)) return { bindings: [] };

  if (provider.interface === 'IdentityProvider') {
    const infrastructure = jsonObject(provider.config?.identityInfrastructure) ?? jsonObject(provider.config?.infrastructure);
    if (infrastructure?.kind === 'ory' && infrastructure.provision !== false) {
      return { bindings: [], diagnostic: { severity: 'error', code: 'LOCAL_TARGET_INCOMPATIBLE', subjectId: provider.id,
        message: 'aws-local has no owned Ory identity stack; run it on the local target or select an external identity provider.' } };
    }
  }

  if (provider.interface === 'AnalyticalDatabase' && provider.implementation === 'clickhouse') {
    const config = localProviderConfig(provider);
    if (config.provision === false) {
      return {
        resource: {
          ...common,
          kind: 'external',
          provider: 'clickhouse',
          responsibility: 'The caller owns ClickHouse availability, storage, retention, and deletion.',
          lifecycle: { ownership: 'external', retention: 'external' },
          health: { kind: 'external', timeoutMs: 30_000 },
        },
        bindings: [],
      };
    }
    const http = endpoint('http');
    const password = credential('password');
    return { resource: container({ image: 'clickhouse/clickhouse-server:25.7-alpine', ports: [{ name: 'http', containerPort: 8123, protocol: 'http' }], environment: [{ name: 'CLICKHOUSE_USER', binding: 'literal:archimancy' }, { name: 'CLICKHOUSE_PASSWORD', binding: password.id }, { name: 'CLICKHOUSE_DB', binding: 'literal:archimancy' }, { name: 'CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT', binding: 'literal:1' }], volumes: [{ name: `${provider.id}-data`, mountPath: '/var/lib/clickhouse', retained: true }], health: { kind: 'http', path: '/ping', portBinding: http.id, timeoutMs: 60_000 } }), bindings: [http, password] };
  }
  if (provider.interface === 'WorkflowEngine' && provider.implementation === 'hatchet') {
    const databaseId = `${id}.database`;
    const databaseEndpoint: LocalSupervisorBinding = {
      id: `endpoint:${provider.id}:database`, owner: databaseId, kind: 'endpoint', sensitivity: 'public',
      value: `archimancy-local://${provider.id}/database`, format: 'url',
    };
    const api = endpoint('api');
    const grpc = endpoint('grpc', 'authority');
    const workerToken: LocalSupervisorBinding = {
      id: `workflow:${provider.id}:worker-token`, owner: id, kind: 'targetOutput', sensitivity: 'sensitive',
    };
    const config = localProviderConfig(provider);
    const serverVersion = typeof config.serverVersion === 'string' && /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/u.test(config.serverVersion)
      ? config.serverVersion
      : 'v0.94.10';
    const database: LocalSupervisorContainer = {
      id: databaseId,
      kind: 'container',
      image: 'postgres:17-alpine',
      command: ['postgres', '-c', 'max_connections=200'],
      ports: [{ name: 'database', containerPort: 5432, protocol: 'tcp' }],
      environment: [
        { name: 'POSTGRES_USER', binding: 'literal:hatchet' },
        { name: 'POSTGRES_PASSWORD', binding: 'literal:hatchet' },
        { name: 'POSTGRES_DB', binding: 'literal:hatchet' },
      ],
      volumes: [{ name: `${provider.id}-database`, mountPath: '/var/lib/postgresql/data', retained: true }],
      dependsOn: [],
      lifecycle: common.lifecycle,
      health: { kind: 'tcp', portBinding: databaseEndpoint.id, timeoutMs: 60_000 },
      provenance: common.provenance,
    };
    const workflowEngine: LocalSupervisorContainer = {
      ...common,
      kind: 'container',
      image: `ghcr.io/hatchet-dev/hatchet/hatchet-lite:${serverVersion}`,
      ports: [
        { name: 'api', containerPort: 8888, protocol: 'http' },
        { name: 'grpc', containerPort: 7077, protocol: 'tcp' },
      ],
      environment: [
        {
          name: 'DATABASE_URL',
          template: [
            { kind: 'literal', value: 'postgresql://hatchet:hatchet@' },
            { kind: 'binding', binding: databaseEndpoint.id, transform: 'authority' },
            { kind: 'literal', value: '/hatchet?sslmode=disable' },
          ],
        },
        { name: 'SERVER_AUTH_COOKIE_DOMAIN', binding: 'literal:localhost' },
        { name: 'SERVER_AUTH_COOKIE_INSECURE', binding: 'literal:t' },
        { name: 'SERVER_AUTH_SET_EMAIL_VERIFIED', binding: 'literal:t' },
        { name: 'SERVER_GRPC_BIND_ADDRESS', binding: 'literal:0.0.0.0' },
        { name: 'SERVER_GRPC_INSECURE', binding: 'literal:t' },
        { name: 'SERVER_GRPC_BROADCAST_ADDRESS', binding: grpc.id },
        { name: 'SERVER_GRPC_PORT', binding: 'literal:7077' },
        { name: 'SERVER_INTERNAL_CLIENT_INTERNAL_GRPC_BROADCAST_ADDRESS', binding: 'literal:localhost:7077' },
        { name: 'SERVER_URL', binding: api.id },
      ],
      volumes: [{ name: `${provider.id}-config`, mountPath: '/config', retained: true }],
      dependsOn: [databaseId],
      // A published Docker TCP port may accept before migration and quickstart
      // generate the retained auth configuration. Only mint tokens once the
      // provider's own repository/task-queue readiness endpoint succeeds.
      health: { kind: 'http', path: '/api/ready', portBinding: api.id, timeoutMs: 120_000 },
      readyOutputs: [{
        binding: workerToken.id,
        command: [
          './hatchet-admin', 'token', 'create', '--config', './config',
          '--tenant-id', '707d0855-80ab-4e1f-a156-f1c4546cbf52',
          '--expiresIn', '24h',
        ],
        encoding: 'trimmed-stdout',
      }],
    };
    return { resources: [database, workflowEngine], bindings: [databaseEndpoint, api, grpc, workerToken] };
  }
  return { bindings: [] };
}

function miniStackResource(request: CompileLocalSupervisorPlanRequest): {
  readonly resource: LocalSupervisorContainer;
  readonly bindings: readonly LocalSupervisorBinding[];
} {
  if (!request.allowDockerSocket) {
    return {
      resource: {
        id: 'target:ministack', kind: 'container',
        image: 'ministackorg/ministack:1.4.20-full@sha256:42bd7575bb0be3710e5196a32b6adeb9c96b049e6cf6114c8ae8de90fc8e3e89',
        ports: [{ name: 'aws', containerPort: 4566, protocol: 'http' }],
        environment: [], volumes: [], dependsOn: [],
        lifecycle: { ownership: 'application', retention: 'retained' },
        health: { kind: 'http', path: '/_ministack/health', portBinding: 'endpoint:target:ministack:aws', timeoutMs: 60_000 },
        provenance: { graphNodeId: 'target.aws-local' },
      },
      bindings: [
        { id: 'endpoint:target:ministack:aws', owner: 'target:ministack', kind: 'endpoint', sensitivity: 'public', value: 'archimancy-local://target:ministack/aws' },
        { id: 'credential:target:ministack:access-key', owner: 'target:ministack', kind: 'credential', sensitivity: 'sensitive' },
        { id: 'credential:target:ministack:secret-key', owner: 'target:ministack', kind: 'credential', sensitivity: 'sensitive' },
      ],
    };
  }
  const base = miniStackResource({ ...request, allowDockerSocket: false });
  return {
    ...base,
    resource: {
      ...base.resource,
      environment: [
        { name: 'PERSIST_STATE', binding: 'literal:1' },
        { name: 'RDS_PERSIST', binding: 'literal:1' },
        { name: 'S3_PERSIST', binding: 'literal:1' },
        { name: 'AWS_DEFAULT_REGION', binding: 'literal:us-east-1' },
      ],
      volumes: [
        { name: 'state', mountPath: '/tmp/ministack-state', retained: true },
        { name: 's3', mountPath: '/tmp/ministack-data/s3', retained: true },
        { name: 'docker-socket', mountPath: '/var/run/docker.sock', retained: false, hostPath: '/var/run/docker.sock' },
      ],
    },
  };
}

function awsCompatibleInterface(value: string): boolean {
  return ['TransactionalDatabase', 'IndexStore', 'ObjectStorage', 'EventLog', 'Queue', 'Scheduler', 'ApplicationHost', 'Observability'].includes(value);
}

function localFrameworkCredentialKey(credential: ApplicationFrameworkCredentialDependency): string {
  // Each runtime secret has its own writer and custodian keys.
  if (credential.kind === 'runtime-secret-writer' || credential.kind === 'runtime-secret-custodian') {
    return `${credential.kind}-${credential.environmentName.toLowerCase().replaceAll('_', '-')}`;
  }
  return credential.kind === 'http-context' ? 'context' : credential.kind;
}

function localFrameworkCredentialAuthority(
  artifacts: readonly ApplicationLocalRuntimeArtifact[],
  applicationHostCredentials: readonly ApplicationFrameworkCredentialDependency[],
): { readonly resource: LocalSupervisorResource; readonly bindings: readonly LocalSupervisorBinding[] } | undefined {
  const credentials = new Map<string, ApplicationFrameworkCredentialDependency>();
  for (const credential of artifacts.flatMap(({ frameworkCredentials }) => frameworkCredentials ?? [])) {
    credentials.set(localFrameworkCredentialKey(credential), credential);
  }
  for (const credential of applicationHostCredentials) credentials.set(localFrameworkCredentialKey(credential), credential);
  if (artifacts.some(({ role, workflowGateway }) => role === 'operator' || workflowGateway)) {
    credentials.set('local-resource', {
      kind: 'local-resource',
      environmentName: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN',
    });
  }
  if (credentials.size === 0) return undefined;
  const id = 'authority:framework-credentials';
  return {
    resource: {
      id,
      kind: 'external',
      provider: 'local-credential-authority',
      responsibility: 'The local supervisor generates isolated credentials and persists them only in its mode-0600 credential store.',
      dependsOn: [],
      lifecycle: { ownership: 'application', retention: 'retained' },
      health: { kind: 'external', timeoutMs: 1_000 },
      provenance: { graphNodeId: 'framework.credentials' },
    },
    bindings: [...credentials.keys()].sort().map((name) => ({ id: `credential:framework:${name}`, owner: id, kind: 'credential' as const, sensitivity: 'sensitive' as const })),
  };
}

interface LocalHostEnvironmentCredential {
  readonly namespace: string;
  readonly secretName: string;
  readonly key: string;
  readonly sourceEnvironment: string;
  readonly sourceProperty?: string;
  readonly binding: string;
}

function localHostEnvironmentCredentialAuthority(
  generatedSecrets: readonly ApplicationGeneratedSecretRequirement[],
): {
  readonly resource: LocalSupervisorResource;
  readonly bindings: readonly LocalSupervisorBinding[];
} | undefined {
  const sources = localHostEnvironmentCredentials(generatedSecrets);
  if (sources.length === 0) return undefined;
  const id = 'authority:host-environment';
  return {
    resource: {
      id,
      kind: 'external',
      provider: 'operation-host-environment',
      responsibility: 'The operation host supplies only explicitly declared variable names. Values never enter the local plan, state, logs, or generated credential store.',
      dependsOn: [],
      lifecycle: { ownership: 'external', retention: 'external' },
      health: { kind: 'external', timeoutMs: 1_000 },
      provenance: { graphNodeId: 'framework.hostEnvironment' },
    },
    bindings: sources.map((source) => ({
      id: source.binding,
      owner: id,
      kind: 'hostEnvironment',
      sensitivity: 'sensitive',
      sourceEnvironment: source.sourceEnvironment,
      ...(source.sourceProperty ? { sourceProperty: source.sourceProperty } : {}),
    })),
  };
}

function localHostEnvironmentCredentials(
  generatedSecrets: readonly ApplicationGeneratedSecretRequirement[],
): readonly LocalHostEnvironmentCredential[] {
  const candidates: Array<Omit<LocalHostEnvironmentCredential, 'binding'>> = [];
  for (const requirement of generatedSecrets) {
    for (const [key, value] of Object.entries(requirement.values)) {
      if (value.kind !== 'hostEnvironment' && value.kind !== 'hostEnvironmentJson') continue;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(value.name)) {
        throw new Error(`Generated Secret ${requirement.namespace}/${requirement.name}/${key} has invalid host environment variable ${value.name}.`);
      }
      candidates.push({
        namespace: requirement.namespace,
        secretName: requirement.name,
        key,
        sourceEnvironment: value.name,
        ...(value.kind === 'hostEnvironmentJson' ? { sourceProperty: value.property } : {}),
      });
    }
  }
  const bySecretKey = new Map<string, Omit<LocalHostEnvironmentCredential, 'binding'>>();
  for (const candidate of candidates) {
    const key = localSecretKey(candidate.namespace, candidate.secretName, candidate.key);
    const prior = bySecretKey.get(key);
    if (prior && (
      prior.sourceEnvironment !== candidate.sourceEnvironment
      || prior.sourceProperty !== candidate.sourceProperty
    )) {
      throw new Error(`Local host environment maps Secret ${candidate.namespace}/${candidate.secretName}/${candidate.key} to both ${prior.sourceEnvironment} and ${candidate.sourceEnvironment}.`);
    }
    bySecretKey.set(key, candidate);
  }
  return [...bySecretKey.values()]
    .map((candidate) => ({
      ...candidate,
      binding: `host-environment:${sha256Hex(`${candidate.namespace}\0${candidate.secretName}\0${candidate.key}\0${candidate.sourceEnvironment}\0${candidate.sourceProperty ?? ''}`).slice(0, 24)}`,
    }))
    .sort((left, right) => left.binding.localeCompare(right.binding));
}

function localSecretKey(namespace: string, secretName: string, key: string): string {
  return `${namespace}\0${secretName}\0${key}`;
}

function awsLocalRuntimeEnvironment(
  plan: ApplicationAwsDeploymentPlan,
  workloadNodeId: string,
  options: {
    readonly providerNodeIds?: readonly string[];
    readonly scheduleAccess?: boolean;
    readonly eventConsumer?: string;
  } = {},
): readonly LocalSupervisorProcess['environment'][number][] {
  const workload = plan.resources.find(({ semanticNodeId, service, resourceType }) =>
    semanticNodeId === workloadNodeId
    && service === 'ecs'
    && ['fargate-service', 'fargate-runtime-service', 'fargate-worker'].includes(resourceType));
  const providerIds = new Set(options.providerNodeIds ?? []);
  const configuredResourceIds = new Set([
    ...awsPlanStringArray(workload, 'runtimePublicOutputResourceIds'),
    ...awsPlanStringArray(workload, 'eventStreamResourceIds'),
    ...awsPlanStringArray(workload, 'actorRuntimeResourceIds'),
    ...awsPlanStringArray(workload, 'lakehouseResourceIds'),
    ...awsPlanStringArray(workload, 'observabilityResourceIds'),
    ...awsPlanStringArray(workload, 'runtimeSecretResourceIds'),
  ]);
  if (!workload) {
    for (const resource of plan.resources) {
      if (resource.semanticNodeId && providerIds.has(resource.semanticNodeId)) configuredResourceIds.add(resource.id);
    }
  }
  const exactResources = plan.resources.filter(({ id }) => configuredResourceIds.has(id));
  const runtimeBindingNames = new Set(awsPlanStringArray(workload, 'runtimeBindingEnvironmentNames'));
  if (!workload) {
    const providerResourceIds = new Set(exactResources.map(({ id }) => id));
    for (const binding of plan.runtimeBindings) if (providerResourceIds.has(binding.resourceId)) runtimeBindingNames.add(binding.environmentName);
  }
  const scheduleAccess = options.scheduleAccess === true || workload?.configuration.scheduleAccess === true;
  const environment: LocalSupervisorProcess['environment'][number][] = [];
  const add = (name: string, binding: string): void => {
    if (!environment.some((entry) => entry.name === name)) environment.push({ name, binding });
  };
  const output = (resourceId: string, name: string): string => awsLocalOutputBindingId(resourceId, name);
  const exactRuntimeBindings = plan.runtimeBindings.filter(({ environmentName }) => runtimeBindingNames.has(environmentName));
  const requiresAws = exactResources.length > 0 || exactRuntimeBindings.length > 0 || scheduleAccess;
  if (requiresAws) {
    add('AWS_ENDPOINT_URL', 'endpoint:target:ministack:aws');
    add('ARCHIMANCY_AWS_ENDPOINT', 'endpoint:target:ministack:aws');
    add('AWS_ACCESS_KEY_ID', 'credential:target:ministack:access-key');
    add('AWS_SECRET_ACCESS_KEY', 'credential:target:ministack:secret-key');
    add('AWS_REGION', 'literal:us-east-1');
    add('AWS_DEFAULT_REGION', 'literal:us-east-1');
    add('ARCHIMANCY_AWS_ACCOUNT_ID', 'literal:000000000001');
  }
  for (const binding of exactRuntimeBindings) {
    const index = plan.runtimeBindings.findIndex(({ id }) => id === binding.id);
    if (index < 0) throw new Error(`AWS-local runtime binding ${binding.id} is absent from its canonical plan.`);
    add(`ARCHIMANCY_AWS_RUNTIME_BINDING_${index}`, awsLocalRuntimeBindingId(binding.id));
  }
  if (exactRuntimeBindings.length > 0) add('NODE_OPTIONS', 'literal:--import=@archimancy/runtime-aws/bootstrap');

  for (const resource of exactResources) {
    if (!resource.semanticNodeId) continue;
    for (const declared of resource.outputs.filter(({ sensitivity }) => sensitivity === 'public')) {
      add(awsLocalOutputEnvironmentName(output(resource.id, declared.name)), output(resource.id, declared.name));
    }
  }

  const streamIds = new Set([
    ...awsPlanStringArray(workload, 'eventStreamResourceIds'),
    ...(typeof workload?.configuration.eventStreamResourceId === 'string' ? [workload.configuration.eventStreamResourceId] : []),
    ...(options.eventConsumer ? exactResources.filter(({ service, resourceType }) => service === 'kinesis' && resourceType === 'stream').map(({ id }) => id) : []),
  ]);
  const streams = plan.resources.filter(({ id, service, resourceType }) => streamIds.has(id) && service === 'kinesis' && resourceType === 'stream');
  if (streams.length === 1) {
    add('ARCHIMANCY_EVENT_TRANSPORT', 'literal:kinesis');
    add('ARCHIMANCY_EVENT_LOG_PROVIDER', 'literal:kinesis');
    add('ARCHIMANCY_KINESIS_STREAM', output(streams[0]!.id, 'streamName'));
  }
  if (workload?.configuration.eventTransport === 'kinesis') {
    const checkpointId = typeof workload.configuration.checkpointTableResourceId === 'string'
      ? workload.configuration.checkpointTableResourceId
      : undefined;
    if (checkpointId) add('ARCHIMANCY_KINESIS_CHECKPOINT_TABLE', output(checkpointId, 'tableName'));
    if (typeof workload.configuration.consumer === 'string') add('ARCHIMANCY_KINESIS_CONSUMER', `literal:${workload.configuration.consumer}`);
    if (typeof workload.configuration.processorConcurrency === 'number') add('ARCHIMANCY_PROCESSOR_CONCURRENCY', `literal:${workload.configuration.processorConcurrency}`);
    if (typeof workload.configuration.databaseEnvironmentName === 'string') add('ARCHIMANCY_DATABASE_URL_BINDING', `literal:${workload.configuration.databaseEnvironmentName}`);
  }
  if (!workload && options.eventConsumer && streams.length === 1) {
    const checkpoint = plan.resources.find(({ id }) => id === 'framework.kinesis-checkpoints');
    if (!checkpoint) throw new Error(`AWS-local event consumer ${options.eventConsumer} has no DynamoDB checkpoint authority.`);
    add('ARCHIMANCY_KINESIS_CHECKPOINT_TABLE', output(checkpoint.id, 'tableName'));
    add('ARCHIMANCY_KINESIS_CONSUMER', `literal:${options.eventConsumer}`);
  }

  const objectStores = exactResources.filter(({ service, resourceType, configuration }) =>
    service === 's3'
    && resourceType === 'bucket'
    && configuration.purpose !== 'athena-query-results'
    && configuration.authority !== 'celld-fleet');
  if (objectStores.length === 1) {
    const store = objectStores[0]!;
    add('ARCHIMANCY_OBJECT_STORAGE_ENABLED', 'literal:true');
    add('ARCHIMANCY_OBJECT_STORAGE_BUCKET', output(store.id, 'bucketName'));
    add('ARCHIMANCY_OBJECT_STORAGE_REGION', `literal:${plan.region}`);
    add('ARCHIMANCY_OBJECT_STORAGE_PREFIX', `literal:${typeof store.configuration.prefix === 'string' ? store.configuration.prefix : ''}`);
    add('ARCHIMANCY_OBJECT_STORAGE_ENDPOINT', 'endpoint:target:ministack:aws');
    add('ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE', 'literal:true');
  }
  for (const binding of awsPlanObjectArray(workload, 'objectStorageBindings')) {
    const purpose = typeof binding.purpose === 'string' ? binding.purpose : undefined;
    const resourceId = typeof binding.resourceId === 'string' ? binding.resourceId : undefined;
    const store = resourceId ? plan.resources.find(({ id, service, resourceType }) => id === resourceId && service === 's3' && resourceType === 'bucket') : undefined;
    if (!store || (purpose !== 'task' && purpose !== 'rebuild')) throw new Error(`AWS-local object binding ${stableJson(binding)} is invalid.`);
    const prefix = purpose === 'task' ? 'ARCHIMANCY_TASK_OBJECT' : 'ARCHIMANCY_REBUILD_OBJECT';
    add(`${prefix}_BUCKET`, output(store.id, 'bucketName'));
    add(`${prefix}_REGION`, `literal:${plan.region}`);
    add(`${prefix}_PREFIX`, `literal:${typeof store.configuration.prefix === 'string' ? store.configuration.prefix : ''}`);
    add(`${prefix}_ENDPOINT`, 'endpoint:target:ministack:aws');
    add(`${prefix}_FORCE_PATH_STYLE`, 'literal:true');
  }

  if (scheduleAccess) {
    add('ARCHIMANCY_AWS_SCHEDULE_QUEUE_URL', output('scheduler.admission', 'queueUrl'));
    add('ARCHIMANCY_AWS_SCHEDULE_QUEUE_ARN', output('scheduler.admission', 'queueArn'));
    add('ARCHIMANCY_AWS_SCHEDULE_DLQ_ARN', output('scheduler.dead-letter', 'queueArn'));
    const scheduleGroup = plan.resources.find(({ id }) => id === 'scheduler.group');
    if (!scheduleGroup) throw new Error('AWS-local schedule access has no schedule group authority.');
    add('ARCHIMANCY_AWS_SCHEDULE_GROUP', `literal:${scheduleGroup.physicalName}`);
    add('ARCHIMANCY_AWS_SCHEDULE_ROLE_ARN', output('scheduler.execution-role', 'roleArn'));
  }
  const actor = exactResources.find(({ service, resourceType }) => service === 'ecs' && resourceType === 'celld-fleet');
  if (actor) add('ARCHIMANCY_ACTOR_ENDPOINT', output(actor.id, 'endpoint'));

  const lakehouse = awsLocalLakehouseBindings(plan, exactResources);
  if (lakehouse) add('ARCHIMANCY_AWS_LAKEHOUSE_BINDINGS', `literal:${stableJson(lakehouse)}`);
  return environment;
}

function awsPlanStringArray(resource: ApplicationAwsPlanResource | undefined, key: string): readonly string[] {
  const value = resource?.configuration[key];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

function awsPlanObjectArray(resource: ApplicationAwsPlanResource | undefined, key: string): readonly JsonObject[] {
  const value = resource?.configuration[key];
  return Array.isArray(value)
    ? value.filter((entry): entry is JsonObject => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
    : [];
}

function awsLocalLakehouseBindings(
  plan: ApplicationAwsDeploymentPlan,
  resources: readonly ApplicationAwsPlanResource[],
): Readonly<Record<string, unknown>> | undefined {
  const datasets = resources.filter(({ service, resourceType }) => service === 's3' && resourceType === 'lakehouse-dataset');
  const catalogs = resources.filter(({ service, resourceType }) => service === 'glue' && resourceType === 'catalog-database');
  const queries = resources.filter(({ service, resourceType }) => service === 'athena' && resourceType === 'workgroup');
  if (datasets.length === 0 && queries.length === 0) return undefined;
  return {
    datasets: Object.fromEntries(datasets.map((dataset) => {
      const qualification = typeof dataset.configuration.qualification === 'string' ? dataset.configuration.qualification : dataset.semanticNodeId ?? dataset.id;
      const catalogId = typeof dataset.configuration.catalogResourceId === 'string' ? dataset.configuration.catalogResourceId : undefined;
      const catalog = catalogs.find(({ id }) => id === catalogId);
      if (!catalog) throw new Error(`AWS-local lakehouse dataset ${dataset.id} has no exact catalog binding.`);
      return [qualification, {
        bucket: dataset.physicalName,
        prefix: typeof dataset.configuration.prefix === 'string' ? dataset.configuration.prefix : 'lakehouse',
        region: typeof dataset.configuration.region === 'string' ? dataset.configuration.region : plan.region,
        catalogDatabase: catalog.physicalName,
        forceDeleteUnretainedData: dataset.configuration.forceDeleteUnretainedData === true,
      }];
    })),
    queries: Object.fromEntries(queries.map((query) => {
      const qualification = typeof query.configuration.qualification === 'string' ? query.configuration.qualification : query.semanticNodeId ?? query.id;
      return [qualification, { workgroup: query.physicalName, region: typeof query.configuration.region === 'string' ? query.configuration.region : plan.region }];
    })),
  };
}

/** Generated task and projection object runtimes retain their exact declared storage authority. */
function localRuntimeEnvironment(
  request: CompileLocalSupervisorPlanRequest,
  providers: readonly ApplicationProviderNode[],
  declaredBindings: readonly LocalSupervisorBinding[],
  diagnostics: LocalSupervisorDiagnostic[],
  frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[],
  preferredObjectStorageProviderId?: string | null,
  workloadNodeId?: string,
): readonly LocalSupervisorProcess['environment'][number][] {
  const environment: LocalSupervisorProcess['environment'][number][] = [];
  const add = (name: string, entry: { readonly binding: string } | { readonly template: readonly LocalSupervisorEnvironmentSegment[] }): void => {
    if (!environment.some((candidate) => candidate.name === name)) environment.push({ name, ...entry });
  };
  const provider = (providerInterface: string, preferredNodeId?: string): ApplicationProviderNode | undefined =>
    providers.find((candidate) => candidate.id === (preferredNodeId ? localProviderAuthorityId(preferredNodeId, request.graph) : undefined))
    ?? providers.find((candidate) => candidate.interface === providerInterface);
  const bindingExists = (id: string): boolean => declaredBindings.some((candidate) => candidate.id === id);
  const providerIds = new Set(providers.map(({ id }) => id));
  const logicalProviderIds = new Set(request.graph.nodes
    .filter((node): node is ApplicationProviderNode => node.kind === 'provider'
      && providerIds.has(localProviderAuthorityId(node.id, request.graph)))
    .map(({ id }) => id));
  const hostCredentials = new Map(
    localHostEnvironmentCredentials(request.generatedSecrets ?? [])
      .map((credential) => [localSecretKey(credential.namespace, credential.secretName, credential.key), credential]),
  );
  for (const binding of request.graph.providerBindings.filter(({ provider: providerRef }) => logicalProviderIds.has(providerRef.nodeId))) {
    for (const [name, value] of Object.entries(binding.runtime.env ?? {})) {
      if (typeof value === 'string' && !value.includes('${')) add(name, { binding: `literal:${value}` });
    }
    for (const [name, secretBinding] of Object.entries(binding.runtime.secretEnv ?? {})) {
      const secretName = secretBinding.secret.name;
      const key = secretBinding.key;
      if (typeof secretName !== 'string' || typeof key !== 'string') {
        diagnostics.push({
          severity: 'error',
          code: 'LOCAL_PROVIDER_UNRESOLVED',
          message: `Local callable provider ${binding.provider.nodeId} has a non-concrete Secret binding for ${name}.`,
          subjectId: binding.provider.nodeId,
        });
        continue;
      }
      const namespace = typeof secretBinding.secret.namespace === 'string'
        ? secretBinding.secret.namespace
        : request.graph.metadata.namespace ?? request.graph.metadata.name;
      const hostCredential = hostCredentials.get(localSecretKey(namespace, secretName, key));
      if (hostCredential && bindingExists(hostCredential.binding)) {
        add(name, { binding: hostCredential.binding });
      }
    }
  }
  const databaseProviders = new Map<string, ApplicationProviderNode>();
  const postgresModels = request.graph.nodes.filter((node): node is Extract<ApplicationGraphNode, { kind: 'model' }> =>
    node.kind === 'model' && node.runtime?.provider === 'postgres'
      && providerIds.has(applicationTransactionalDatabaseNodeId(request.graph, node.database.nodeId) ?? node.database.nodeId));
  for (const model of postgresModels) {
    const selected = provider('TransactionalDatabase', model.database.nodeId);
    if (!selected) continue;
    databaseProviders.set(selected.id, selected);
    const selectedConfig = localProviderConfig(selected);
    if (jsonObject(selectedConfig.externalConnection)?.kind === 'environment') {
      const namespace = model.runtime?.secretNamespace
        ?? request.graph.metadata.namespace
        ?? request.graph.metadata.name;
      const requirement = (request.generatedSecrets ?? []).find((candidate) =>
        candidate.namespace === namespace && candidate.name === model.runtime?.secretName);
      if (!requirement || !model.runtime) {
        diagnostics.push({
          severity: 'error',
          code: 'LOCAL_PROVIDER_UNRESOLVED',
          subjectId: selected.id,
          message: `Local external PostgreSQL provider ${selected.id} has no generated connection projection.`,
        });
        continue;
      }
      add(model.runtime.connectionEnvName, {
        template: localGeneratedSecretTemplate(requirement, 'uri', hostCredentials),
      });
    }
  }
  const primaryDatabase = [...databaseProviders.values()][0] ?? provider('TransactionalDatabase');
  if (primaryDatabase) {
    const model = postgresModels.find((candidate) => sameApplicationTransactionalDatabase(request.graph, candidate.database.nodeId, primaryDatabase.id));
    const existing = model?.runtime?.connectionEnvName ? environment.find(({ name }) => name === model.runtime?.connectionEnvName) : undefined;
    const databaseTemplate = existing && 'template' in existing ? existing.template : undefined;
    if (databaseTemplate) {
      add('DATABASE_URL', { template: databaseTemplate });
      if (providers.some(candidate => candidate.interface === 'JobRuntime' && candidate.implementation === 'local-job-runtime')) {
        add('ARCHIMANCY_JOB_DATABASE_URL', { template: databaseTemplate });
      }
      add('ARCHIMANCY_SIGNAL_DATABASE_URL', { template: databaseTemplate });
      if (providers.some(({ interface: providerInterface }) => providerInterface === 'Scheduler')) {
        add('ARCHIMANCY_SCHEDULE_DATABASE_URL', { template: databaseTemplate });
      }
    }
  }
  const externalAnalyticsProvider = provider('AnalyticalDatabase');
  const analyticsConfig = externalAnalyticsProvider ? localProviderConfig(externalAnalyticsProvider) : undefined;
  if (externalAnalyticsProvider && jsonObject(analyticsConfig?.externalConnection)?.kind === 'environment') {
    const credentials = jsonObject(analyticsConfig?.credentialsSecret);
    const secretName = typeof credentials?.name === 'string' ? credentials.name : undefined;
    const namespace = typeof credentials?.namespace === 'string'
      ? credentials.namespace
      : request.graph.metadata.namespace ?? request.graph.metadata.name;
    const requirement = secretName
      ? (request.generatedSecrets ?? []).find((candidate) =>
          candidate.namespace === namespace && candidate.name === secretName)
      : undefined;
    if (!requirement) {
      diagnostics.push({
        severity: 'error',
        code: 'LOCAL_PROVIDER_UNRESOLVED',
        subjectId: externalAnalyticsProvider.id,
        message: `Local external ClickHouse provider ${externalAnalyticsProvider.id} has no generated credential projection.`,
      });
    } else {
      const endpoint = analyticsConfig?.endpoint;
      const database = analyticsConfig?.database;
      if (typeof endpoint !== 'string' || !endpoint.trim()) {
        diagnostics.push({
          severity: 'error',
          code: 'LOCAL_PROVIDER_UNRESOLVED',
          subjectId: externalAnalyticsProvider.id,
          message: `Local external ClickHouse provider ${externalAnalyticsProvider.id} has no resolved endpoint.`,
        });
      } else {
        add('ARCHIMANCY_CLICKHOUSE_ENDPOINT', { binding: `literal:${endpoint}` });
        add('ARCHIMANCY_CLICKHOUSE_DATABASE', { binding: `literal:${typeof database === 'string' && database ? database : 'default'}` });
        add('ARCHIMANCY_CLICKHOUSE_USERNAME', {
          template: localGeneratedSecretTemplate(requirement, 'username', hostCredentials),
        });
        add('ARCHIMANCY_CLICKHOUSE_PASSWORD', {
          template: localGeneratedSecretTemplate(requirement, 'password', hostCredentials),
        });
      }
    }
  }
  const processor = request.graph.nodes.find((node): node is Extract<ApplicationGraphNode, { kind: 'processor' }> => node.kind === 'processor');
  const eventProviderId = processor?.eventLog?.nodeId;
  const events = provider('EventLog', eventProviderId);
  if (events) {
    const config = localProviderConfig(events);
    if (config.provision === false) {
      const servers = localExternalEventLogServers(config);
      const projected = environment.find(({ name }) => name === 'ARCHIMANCY_NATS_SERVERS');
      const expected = servers ? `literal:${JSON.stringify(servers)}` : undefined;
      if (!expected || !projected || !('binding' in projected) || projected.binding !== expected) {
        diagnostics.push({
          severity: 'error',
          code: 'LOCAL_PROVIDER_UNRESOLVED',
          subjectId: events.id,
          message: `External EventLog ${events.id} requires its exact selected ARCHIMANCY_NATS_SERVERS runtime projection before local startup.`,
        });
      }
    }
  }
  const workflows = provider('WorkflowEngine');
  if (workflows && bindingExists(`workflow:${workflows.id}:worker-token`)) {
    // Cluster projections must not shadow the selected local engine endpoints
    // or its brokered worker credential.
    const localWorkflowNames = new Set(['HATCHET_CLIENT_TOKEN', 'HATCHET_CLIENT_HOST_PORT', 'HATCHET_CLIENT_API_URL', 'HATCHET_CLIENT_TLS_STRATEGY']);
    for (let index = environment.length - 1; index >= 0; index -= 1) {
      if (localWorkflowNames.has(environment[index]!.name)) environment.splice(index, 1);
    }
    add('HATCHET_CLIENT_TOKEN', { binding: `workflow:${workflows.id}:worker-token` });
    add('HATCHET_CLIENT_HOST_PORT', { binding: `endpoint:${workflows.id}:grpc` });
    add('HATCHET_CLIENT_API_URL', { binding: `endpoint:${workflows.id}:api` });
    add('HATCHET_CLIENT_TLS_STRATEGY', { binding: 'literal:none' });
  }
  const qualifiedHatchetSchedulers = providers.filter((candidate) =>
    candidate.interface === 'Scheduler'
    && candidate.implementation === 'hatchet-scheduler');
  for (const scheduler of qualifiedHatchetSchedulers) {
    const schedulerConfig = jsonObject(scheduler.config?.scheduler) ?? {};
    const explicitWorkflowEngine = jsonObject(schedulerConfig.workflowEngine);
    const owner = !explicitWorkflowEngine && workflows ? workflows : scheduler;
    if (!bindingExists(`workflow:${owner.id}:worker-token`)) continue;
    const suffix = sha256Hex(scheduler.id).slice(0, 12).toUpperCase();
    add(`ARCHIMANCY_HATCHET_SCHEDULER_TOKEN_${suffix}`, {
      binding: `workflow:${owner.id}:worker-token`,
    });
    add(`ARCHIMANCY_HATCHET_SCHEDULER_HOST_${suffix}`, {
      binding: `endpoint:${owner.id}:grpc`,
    });
    add(`ARCHIMANCY_HATCHET_SCHEDULER_API_${suffix}`, {
      binding: `endpoint:${owner.id}:api`,
    });
    add(`ARCHIMANCY_HATCHET_SCHEDULER_TLS_${suffix}`, {
      binding: 'literal:none',
    });
  }
  const indexes = providers.filter(candidate => candidate.interface === 'IndexStore');
  // Writers use conventional names; readers use qualified names. Reuse declared
  // workload dependencies to identify the writer instead of choosing graph order.
  const writerIds = new Set<string>();
  const pendingWriters = workloadNodeId ? [workloadNodeId] : [];
  const visitedWriters = new Set<string>();
  while (pendingWriters.length) {
    const id = pendingWriters.shift()!;
    if (visitedWriters.has(id)) continue;
    visitedWriters.add(id);
    const node = request.graph.nodes.find(candidate => candidate.id === id);
    if (node?.kind === 'projection') writerIds.add(localProviderAuthorityId(node.provider.nodeId, request.graph));
    else if (node?.kind === 'workflowWorker' || node?.kind === 'workflowHandler' || node?.kind === 'taskHandler') {
      pendingWriters.push(...applicationWorkloadDependencyNodeIds(node));
    }
  }
  if (writerIds.size > 1) diagnostics.push({
    severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', ...(workloadNodeId ? { subjectId: workloadNodeId } : {}),
    message: 'Local projection writers require one exact IndexStore authority for conventional runtime variables.',
  });
  const conventionalIndexId = writerIds.size === 1 ? [...writerIds][0]
    : writerIds.size === 0 && indexes.length === 1 ? indexes[0]!.id : undefined;
  if (indexes.length > 1 && !conventionalIndexId && environment.some(entry =>
    /^(ARCHIMANCY_VALKEY|ARCHIMANCY_REBUILD_VALKEY)_(HOST|PORT|PASSWORD)$/.test(entry.name))) diagnostics.push({
    severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', ...(workloadNodeId ? { subjectId: workloadNodeId } : {}),
    message: 'Local conventional IndexStore projection has no exact writer authority among multiple selected providers.',
  });
  for (const index of indexes) {
    if (localProviderConfig(index).provision === false) {
      const config = localProviderConfig(index);
      const connection = localExternalValkeyConnection(config);
      if (connection) {
        const project = (name: string, binding: string): void => {
          const prior = environment.find(entry => entry.name === name);
          if (prior && (!('binding' in prior) || prior.binding !== binding)) diagnostics.push({
            severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', subjectId: index.id,
            message: `Local external IndexStore ${index.id} projection for ${name} conflicts with its selected binding.`,
          });
          else add(name, { binding });
        };
        const prefixes = index.id === conventionalIndexId ? ['ARCHIMANCY_VALKEY', 'ARCHIMANCY_REBUILD_VALKEY'] : [];
        for (const prefix of prefixes) {
          project(`${prefix}_HOST`, `literal:${connection.host}`);
          project(`${prefix}_PORT`, `literal:${connection.port}`);
        }
        // Generated query readers use the logical provider identity; aliases
        // retain their reader names while sharing the selected external source.
        const suffixes = [...logicalProviderIds].filter(id => localProviderAuthorityId(id, request.graph) === index.id)
          .map(id => sha256Hex(id).slice(0, 12).toUpperCase());
        for (const suffix of suffixes) {
          project(`ARCHIMANCY_VALKEY_HOST_${suffix}`, `literal:${connection.host}`);
          project(`ARCHIMANCY_VALKEY_PORT_${suffix}`, `literal:${connection.port}`);
        }
        const authentication = jsonObject(config.authentication);
        if (authentication?.mode === 'password') {
          const secret = jsonObject(authentication.secret);
          const namespace = typeof secret?.namespace === 'string' ? secret.namespace
            : request.graph.metadata.namespace ?? request.graph.metadata.name;
          const key = typeof authentication.key === 'string' ? authentication.key : 'password';
          const credential = typeof secret?.name === 'string'
            ? hostCredentials.get(localSecretKey(namespace, secret.name, key)) : undefined;
          if (!credential || !bindingExists(credential.binding)) diagnostics.push({
            severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', subjectId: index.id,
            message: 'External IndexStore password authentication requires its declared host Secret source; no anonymous or generated credential substitute is permitted.',
          });
          else {
            for (const prefix of prefixes) project(`${prefix}_PASSWORD`, credential.binding);
            for (const suffix of suffixes) project(`ARCHIMANCY_VALKEY_PASSWORD_${suffix}`, credential.binding);
          }
        } else if (authentication && authentication.mode !== 'anonymous') diagnostics.push({
          severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', subjectId: index.id,
          message: 'External IndexStore has an unsupported local authentication mode.',
        });
      }
    }
  }
  const analytics = provider('AnalyticalDatabase');
  if (analytics && bindingExists(`endpoint:${analytics.id}:http`)) {
    add('ARCHIMANCY_CLICKHOUSE_ENDPOINT', { binding: `endpoint:${analytics.id}:http` });
    add('ARCHIMANCY_CLICKHOUSE_DATABASE', { binding: 'literal:archimancy' });
    add('ARCHIMANCY_CLICKHOUSE_USERNAME', { binding: 'literal:archimancy' });
    add('ARCHIMANCY_CLICKHOUSE_PASSWORD', { binding: `credential:${analytics.id}:password` });
  }
  const objects = preferredObjectStorageProviderId === null
    ? undefined
    : provider('ObjectStorage', preferredObjectStorageProviderId);
  if (objects && jsonObject(objects.config?.objectStorage)?.enabled === false) {
    const prior = environment.find(entry => entry.name === 'ARCHIMANCY_OBJECT_STORAGE_ENABLED');
    if (prior && (!('binding' in prior) || prior.binding !== 'literal:false')) {
      diagnostics.push({ severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', subjectId: objects.id,
        message: `Disabled local ObjectStorage ${objects.id} conflicts with its runtime enabled projection.` });
    } else add('ARCHIMANCY_OBJECT_STORAGE_ENABLED', { binding: 'literal:false' });
  } else if (objects && jsonObject(objects.config?.objectStorage)?.kind === 's3'
    && jsonObject(objects.config?.objectStorage)?.ownership !== 'direct-provisioned') {
    const namespace = request.graph.metadata.namespace ?? request.graph.metadata.name;
    const project = (name: string, binding: string): void => {
      const prior = environment.find(entry => entry.name === name);
      if (prior && (!('binding' in prior) || prior.binding !== binding)) {
        diagnostics.push({ severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', subjectId: objects.id,
          message: `Local external ObjectStorage ${objects.id} projection for ${name} conflicts with its selected binding.` });
      } else add(name, { binding });
    };
    try {
      for (const entry of applicationObjectStorageEnvironment({ ...request.graph, nodes: [objects] }, namespace, `Local ObjectStorage ${objects.id}`)) {
        if (typeof entry.name !== 'string') throw new Error('ObjectStorage environment name is missing.');
        if (typeof entry.value === 'string' && !entry.value.includes('${')) {
          project(entry.name, `literal:${entry.value}`);
          continue;
        }
        const secret = jsonObject(jsonObject(entry.valueFrom)?.secretKeyRef);
        const credential = typeof secret?.name === 'string' && typeof secret.key === 'string'
          ? hostCredentials.get(localSecretKey(namespace, secret.name, secret.key)) : undefined;
        if (credential && bindingExists(credential.binding)) project(entry.name, credential.binding);
        else if (secret?.optional !== true) diagnostics.push({ severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', subjectId: objects.id,
          message: `Local external ObjectStorage ${objects.id} has no declared host projection for ${entry.name}; no service or credential substitution is permitted.` });
      }
    } catch (cause) {
      diagnostics.push({ severity: 'error', code: 'LOCAL_PROVIDER_UNRESOLVED', subjectId: objects.id,
        message: cause instanceof Error ? cause.message : `Local external ObjectStorage ${objects.id} projection failed.` });
    }
  }
  for (const credential of frameworkCredentials) {
    const { environmentName } = credential;
    const binding = `credential:framework:${localFrameworkCredentialKey(credential)}`;
    if (bindingExists(binding)) add(environmentName, { binding });
  }
  if (bindingExists('endpoint:runtime:local-resource-authority:http')) add('ARCHIMANCY_LOCAL_RESOURCE_URL', { binding: 'endpoint:runtime:local-resource-authority:http' });
  add('ARCHIMANCY_INSTALLATION_SPEC', { binding: `literal:${stableJson(request.installationSpec ?? { name: request.graph.metadata.name, profile: request.profile })}` });
  add('ARCHIMANCY_PROFILE_VARIANT', { binding: `literal:${request.profile}` });
  add('ARCHIMANCY_NAMESPACE', { binding: `literal:${typeof request.installationSpec?.name === 'string' ? request.installationSpec.name : request.graph.metadata.name}` });
  add('ARCHIMANCY_PROCESSOR_CONCURRENCY', { binding: 'literal:16' });
  add('ARCHIMANCY_PROCESSOR_MAX_ACK_PENDING', { binding: 'literal:16' });
  return environment;
}

function localGeneratedSecretTemplate(
  requirement: ApplicationGeneratedSecretRequirement,
  key: string,
  hostCredentials: ReadonlyMap<string, LocalHostEnvironmentCredential>,
  stack: ReadonlySet<string> = new Set(),
): readonly LocalSupervisorEnvironmentSegment[] {
  if (stack.has(key)) {
    throw new Error(`Local generated Secret ${requirement.namespace}/${requirement.name} has a cyclic template at ${key}.`);
  }
  const contract = requirement.values[key];
  if (!contract) {
    throw new Error(`Local generated Secret ${requirement.namespace}/${requirement.name} is missing key ${key}.`);
  }
  if (contract.kind === 'publicLiteral') {
    return [{ kind: 'literal', value: contract.value }];
  }
  if (contract.kind === 'hostEnvironment' || contract.kind === 'hostEnvironmentJson') {
    const binding = hostCredentials.get(localSecretKey(requirement.namespace, requirement.name, key));
    if (!binding) {
      throw new Error(`Local generated Secret ${requirement.namespace}/${requirement.name}/${key} has no host binding.`);
    }
    return [{ kind: 'binding', binding: binding.binding }];
  }
  if (contract.kind !== 'template') {
    throw new Error(`Local generated Secret ${requirement.namespace}/${requirement.name}/${key} is not reproducible from declared environment inputs.`);
  }
  const nextStack = new Set([...stack, key]);
  return contract.segments.flatMap((segment): readonly LocalSupervisorEnvironmentSegment[] =>
    segment.kind === 'literal'
      ? [{ kind: 'literal', value: segment.value }]
      : localGeneratedSecretTemplate(requirement, segment.key, hostCredentials, nextStack).map((nested) =>
          nested.kind === 'binding' && segment.transform
            ? { ...nested, transform: segment.transform }
            : nested));
}

/**
 * Returns only providers reachable from one executable semantic boundary.
 *
 * Provider edges point toward their consumers while workload dependency edges
 * point away from the executable node, so both shapes are resolved explicitly.
 * This keeps local execution faithful to production authority: adding an
 * unrelated database, object store, or workflow engine does not place its
 * credentials in every process.
 */
function localProvidersForWorkload(
  workloadNodeId: string,
  graph: ApplicationGraph,
  providers: readonly ApplicationProviderNode[],
): readonly ApplicationProviderNode[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  if (!nodes.has(workloadNodeId)) return [];
  const closure = new Set<string>([workloadNodeId]);
  const queue = [workloadNodeId];
  const workload = nodes.get(workloadNodeId);
  const hostsApplicationSchedules = workload?.kind === 'server'
    || (workload?.kind === 'provider' && workload.interface === 'ApplicationHost');
  if (hostsApplicationSchedules) {
    for (const node of graph.nodes) {
      if (node.kind !== 'schedule' || closure.has(node.id)) continue;
      closure.add(node.id);
      queue.push(node.id);
    }
  }
  // The generated ApplicationHost implements browser object intents itself;
  // object stores are therefore implicit host dependencies even though the
  // authored graph does not fabricate edges from a provider node to them.
  if (workload?.kind === 'provider' && workload.interface === 'ApplicationHost') {
    for (const node of graph.nodes) {
      if (
        node.kind !== 'objectStore'
        || node.browserAccess === undefined
        || (node.browserAccess?.upload === 'none' && node.browserAccess?.download === 'none')
        || closure.has(node.id)
      ) continue;
      closure.add(node.id);
      queue.push(node.id);
    }
  }
  while (queue.length > 0) {
    const source = queue.shift()!;
    for (const edge of graph.edges) {
      if (edge.from.nodeId !== source || closure.has(edge.to.nodeId)) continue;
      const target = nodes.get(edge.to.nodeId);
      if (!target || target.kind === 'provider') continue;
      closure.add(target.id);
      queue.push(target.id);
    }
    for (const dependencyId of applicationWorkloadDependencyNodeIds(nodes.get(source))) {
      if (closure.has(dependencyId) || !nodes.has(dependencyId)) continue;
      closure.add(dependencyId);
      queue.push(dependencyId);
    }
  }

  const providerIds = new Set<string>();
  const availableProviderIds = new Set(providers.map(({ id }) => id));
  const addProvider = (providerId: string): void => {
    const authorityId = localProviderAuthorityId(providerId, graph);
    if (availableProviderIds.has(authorityId)) providerIds.add(authorityId);
  };
  for (const edge of graph.edges) {
    if (closure.has(edge.from.nodeId)) addProvider(edge.to.nodeId);
    if (closure.has(edge.to.nodeId)) addProvider(edge.from.nodeId);
  }
  for (const requirement of graph.providerRequirements) {
    if (!closure.has(requirement.consumer.nodeId)) continue;
    const providerId = requirement.provider?.nodeId;
    if (providerId) addProvider(providerId);
  }
  for (const nodeId of closure) {
    for (const providerId of applicationWorkloadProviderNodeIds(nodes.get(nodeId), graph)) {
      addProvider(providerId);
    }
  }
  // Servers and the managed Fetch host may authenticate without an explicit
  // provider edge. Gateways use their typed workload references above.
  const authenticatesRequests = workload?.kind === 'server'
    || (workload?.kind === 'provider' && workload.interface === 'ApplicationHost');
  if (authenticatesRequests) {
    for (const identity of graph.nodes.filter((candidate): candidate is ApplicationProviderNode => candidate.kind === 'provider'
      && candidate.interface === 'IdentityProvider' && !candidate.config?.qualification)) {
      addProvider(identity.id);
    }
  }
  const localJobs = providers.filter(candidate => candidate.interface === 'JobRuntime'
    && candidate.implementation === 'local-job-runtime'
    && (closure.has(candidate.id) || providerIds.has(candidate.id)));
  if (localJobs.length > 0) {
    // Jobs keep their runs in the application's default database: the one physical database, or the authority
    // behind the unqualified TransactionalDatabase binding when the profile selects several.
    const databases = providers.filter(candidate => candidate.interface === 'TransactionalDatabase');
    const defaults = graph.nodes.filter((candidate): candidate is ApplicationProviderNode => candidate.kind === 'provider'
      && candidate.interface === 'TransactionalDatabase' && candidate.config?.qualification === undefined);
    const defaultId = defaults.length === 1 && defaults[0] ? localProviderAuthorityId(defaults[0].id, graph) : undefined;
    const database = databases.length === 1 ? databases[0] : databases.find(candidate => candidate.id === defaultId);
    if (!database) throw new Error("Local durable Jobs need the application's database: bind TransactionalDatabase, or exactly one TransactionalDatabase provider.");
    for (const candidate of [...localJobs, database]) providerIds.add(candidate.id);
  }
  return providers.filter(({ id }) => providerIds.has(id));
}

function jsonObject(value: unknown): JsonObject | undefined {
  // typecast: Provider profile data is already constrained to JsonValue by ApplicationProviderNode.config.
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined;
}

function localProviderConfig(provider: ApplicationProviderNode): JsonObject {
  const config = jsonObject(provider.config) ?? {};
  return Object.values(config)
    .map(jsonObject)
    .find((candidate) => candidate?.kind === provider.implementation)
    ?? config;
}

function localExternalValkeyConnection(config: JsonObject): { readonly host: string; readonly port: number } | undefined {
  const host = config.host;
  const port = config.port ?? 6379;
  if (typeof host !== 'string' || !host || /\s/u.test(host) || localPortableApplicationGraphReference(host)
    || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return { host, port };
}

function localExternalEventLogServers(
  config: JsonObject,
): readonly string[] | undefined {
  const servers = config.servers;
  if (!Array.isArray(servers) || servers.length === 0) return undefined;
  if (servers.some((server) => typeof server !== 'string'
    || !server.trim()
    || localPortableApplicationGraphReference(server))) return undefined;
  // typecast: the preceding closed-array check proves every retained entry is a concrete string.
  return servers as readonly string[];
}

function localPortableApplicationGraphReference(value: string): boolean {
  return (value.startsWith('${') && value.endsWith('}'))
    || /^__KUBERNETES_REF___schema___[A-Za-z0-9_.]+__$/u.test(value);
}

function sha256(value: string): `sha256:${string}` {
  return `sha256:${sha256Hex(value)}`;
}

function stableJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(',')}}`;
}
