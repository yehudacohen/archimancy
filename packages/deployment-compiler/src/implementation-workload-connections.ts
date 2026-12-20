// typecast-file-boundary: Canonical snapshots preserve typed artifact and placement records at this pure admission boundary.
import { type ApplicationGraph, type ApplicationImplementationPlan, canonicalJsonV1String } from '@archimancy/core';
import { type ApplicationRuntimeArtifact, applicationRuntimeArtifactId, validateApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import type { ApplicationRuntimeAccessWorkloadPlacement } from './runtime-access-plan.js';
import { applicationImplementationRuntimeConnections, type ApplicationImplementationRuntimeConnection } from './implementation-runtime-connections.js';

export interface ApplicationImplementationWorkloadConnection {
  readonly workloadIdentity: string;
  readonly environmentScopeIdentity: string;
  readonly connectionEnvName: string;
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly runtimeAdapter: string;
  /** Keep each originating consumer and artifact; this list grants no operation access. */
  readonly consumers: readonly {
    readonly artifactId: string;
    readonly artifactDigest: string;
    readonly connection: ApplicationImplementationRuntimeConnection;
  }[];
}

/** Validate explicit compiled membership before any private connection projection. */
export function applicationImplementationWorkloadConnections(options: {
  readonly graph: ApplicationGraph;
  readonly plan: ApplicationImplementationPlan;
  readonly artifacts: readonly ApplicationRuntimeArtifact[];
  readonly placements: readonly ApplicationRuntimeAccessWorkloadPlacement[];
}): readonly ApplicationImplementationWorkloadConnection[] {
  const captured = JSON.parse(canonicalJsonV1String(options)) as typeof options;
  const connections = applicationImplementationRuntimeConnections(captured.graph, captured.plan);
  const byConsumer = new Map(connections.map(connection => [connection.consumerNodeId, connection]));
  const graphNodes = new Set(captured.graph.nodes.map(node => node.id));
  const artifacts = new Map<string, ApplicationRuntimeArtifact>();
  for (const artifact of captured.artifacts) {
    const id = applicationRuntimeArtifactId(artifact);
    if (validateApplicationRuntimeArtifact(artifact).length > 0 || artifacts.has(id)) throw new Error('WORKLOAD_CONNECTION_ARTIFACT_INVALID');
    if (!artifact.executionNodeIds || !artifact.databaseConsumerNodeIds) throw new Error('WORKLOAD_CONNECTION_MEMBERSHIP_MISSING');
    const foreignExecutions = artifact.executionNodeIds.filter(nodeId => !graphNodes.has(nodeId));
    if ((!graphNodes.has(artifact.nodeId) && artifact.executionNodeIds.length === 0) || foreignExecutions.length) {
      throw new Error('WORKLOAD_CONNECTION_ARTIFACT_FOREIGN', {
        cause: new Error(`Artifact ${id} has missing execution nodes ${foreignExecutions.join(', ') || artifact.nodeId}`),
      });
    }
    if (artifact.databaseConsumerNodeIds.some(nodeId => !byConsumer.has(nodeId))) throw new Error('WORKLOAD_CONNECTION_CONSUMER_FOREIGN');
    artifacts.set(id, artifact);
  }
  const seenWorkloads = new Set<string>();
  const placedArtifacts = new Set<string>();
  const output: ApplicationImplementationWorkloadConnection[] = [];
  for (const placement of captured.placements) {
    if (!placement.workloadIdentity.trim() || seenWorkloads.has(placement.workloadIdentity)) throw new Error('WORKLOAD_CONNECTION_WORKLOAD_INVALID');
    seenWorkloads.add(placement.workloadIdentity);
    if (placement.artifactIds.length === 0 || new Set(placement.artifactIds).size !== placement.artifactIds.length
      || new Set(placement.executionNodeIds).size !== placement.executionNodeIds.length) throw new Error('WORKLOAD_CONNECTION_PLACEMENT_INVALID');
    const members = placement.artifactIds.map(id => {
      const artifact = artifacts.get(id);
      if (!artifact || placedArtifacts.has(id)) throw new Error('WORKLOAD_CONNECTION_ARTIFACT_OWNERSHIP_INVALID');
      placedArtifacts.add(id);
      return artifact;
    });
    const executionIds = new Set(members.flatMap(artifact => artifact.executionNodeIds ?? []));
    if (executionIds.size !== placement.executionNodeIds.length || placement.executionNodeIds.some(id => !executionIds.has(id))) throw new Error('WORKLOAD_CONNECTION_EXECUTION_MEMBERSHIP_MISMATCH');
    if (!placement.environmentScopes?.length) throw new Error('WORKLOAD_CONNECTION_ENVIRONMENT_SCOPE_MISSING');
    const scopeIdentities = new Set<string>();
    const scopedArtifacts = new Set<string>();
    for (const scope of placement.environmentScopes) {
      if (!scope.identity.trim() || scopeIdentities.has(scope.identity) || scope.artifactIds.length === 0) throw new Error('WORKLOAD_CONNECTION_ENVIRONMENT_SCOPE_INVALID');
      scopeIdentities.add(scope.identity);
      const scopeMembers = scope.artifactIds.map(id => {
        if (!placement.artifactIds.includes(id) || scopedArtifacts.has(id)) throw new Error('WORKLOAD_CONNECTION_ENVIRONMENT_SCOPE_OWNERSHIP_INVALID');
        scopedArtifacts.add(id);
        const artifact = artifacts.get(id);
        if (!artifact) throw new Error('WORKLOAD_CONNECTION_ARTIFACT_OWNERSHIP_INVALID');
        return artifact;
      });
      const reserved = new Set(scopeMembers.flatMap(artifact => [
        ...(artifact.runtimeEndpoints ?? []).map(endpoint => endpoint.environmentName),
        ...(artifact.frameworkCredentials ?? []).map(credential => credential.environmentName),
      ]));
      const assignments = new Map<string, ApplicationImplementationWorkloadConnection>();
      for (const artifact of scopeMembers) for (const consumerId of artifact.databaseConsumerNodeIds ?? []) {
        const connection = byConsumer.get(consumerId);
        if (!connection) throw new Error('WORKLOAD_CONNECTION_CONSUMER_FOREIGN');
        if (reserved.has(connection.connectionEnvName)) throw new Error('WORKLOAD_CONNECTION_ENVIRONMENT_RESERVED');
        const previous = assignments.get(connection.connectionEnvName);
        if (previous && (previous.implementationId !== connection.implementationId
          || previous.configurationDigest !== connection.configurationDigest || previous.runtimeAdapter !== connection.runtimeAdapter)) {
          throw new Error('WORKLOAD_CONNECTION_ENVIRONMENT_CONFLICT');
        }
        const origin = { artifactId: applicationRuntimeArtifactId(artifact), artifactDigest: artifact.digest, connection };
        assignments.set(connection.connectionEnvName, {
          workloadIdentity: placement.workloadIdentity, environmentScopeIdentity: scope.identity, connectionEnvName: connection.connectionEnvName,
          implementationId: connection.implementationId, configurationDigest: connection.configurationDigest, runtimeAdapter: connection.runtimeAdapter,
          consumers: [...(previous?.consumers ?? []), origin],
        });
      }
      output.push(...[...assignments.values()].map(assignment => ({ ...assignment, consumers: [...assignment.consumers].sort((a, b) =>
        a.artifactId.localeCompare(b.artifactId) || a.connection.consumerNodeId.localeCompare(b.connection.consumerNodeId)) })));
    }
    if (scopedArtifacts.size !== members.length) throw new Error('WORKLOAD_CONNECTION_ENVIRONMENT_SCOPE_INCOMPLETE');
  }
  if (placedArtifacts.size !== artifacts.size) throw new Error('WORKLOAD_CONNECTION_ARTIFACT_UNPLACED');
  return freeze(output.sort((a, b) => a.workloadIdentity.localeCompare(b.workloadIdentity) || a.environmentScopeIdentity.localeCompare(b.environmentScopeIdentity) || a.connectionEnvName.localeCompare(b.connectionEnvName)));
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}
