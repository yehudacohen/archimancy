import { canonicalJsonV1String } from '@archimancy/core';
import { applicationJetStreamDeploymentPlan,
  applicationJetStreamDeploymentOwnershipId, applicationJetStreamSubjectPrefixIsValid,
  type ApplicationLocalFixedCapacityBacking,
  applicationLocalFixedCapacityPlan, applicationLocalFixedCapacityDriverOptions } from '@archimancy/deployment-contract';
import type { ApplicationImplementationPhysicalContributor } from './implementation-contributions.js';
import {
  createLocalExternalProviderNodeFactory,
  isLocalContextName,
  isLocalJsonObject,
  isLocalPhysicalName,
  isLocalPort,
  isLocalSha256Digest,
  localDockerScope,
  localOutputReference,
  snapshotLocalFixedCapacityAllocation,
} from './local-contribution-guards.js';
import type { ApplicationDeploymentContribution } from './types.js';

/** API-owned physical allocation; no credential values or ambient Docker selection. */
export interface ApplicationLocalJetStreamAllocation {
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly context: string;
  readonly image: string;
  readonly containerName: string;
  readonly volumeName: string;
  readonly port: number;
  readonly fixedCapacityBacking?: ApplicationLocalFixedCapacityBacking;
}

/** Host effects belong to its compiler-issued workload in the same root, not a second installation. */
export function applicationLocalManagedHostContributor(): ApplicationImplementationPhysicalContributor {
  return { id: '@archimancy/deployment-compiler/providers/managed-application-host',
    providers: [{ package: '@archimancy/archimancy', export: 'ApplicationHost.managed', version: '0.1.0' }],
    contribute(implementation, dependencies) {
      const config = implementation.configuration;
      if (implementation.lifecycle !== 'application' || dependencies.length || !isLocalJsonObject(config)
        || config.kind !== 'managed-application-host' || config.image !== undefined || config.resources !== undefined
        || (config.replicas !== undefined && config.replicas !== 1)
        || Object.keys(config).some(key => !['kind', 'name', 'namespace', 'port', 'replicas'].includes(key))) {
        throw new Error('LOCAL_MANAGED_HOST_CONFIGURATION_UNSUPPORTED');
      }
      return { nodes: [], edges: [], compositionFragments: [] };
    } };
}

/**
 * Pure native Alchemy contribution for the selected managed EventLog. This is
 * not a supervisor plan or a deployment/readiness grant. The API must claim
 * these physical identities before the common root executes them.
 */
export function applicationLocalJetStreamContributor(
  allocations: readonly ApplicationLocalJetStreamAllocation[],
): ApplicationImplementationPhysicalContributor {
  const captured = new Map<string, ApplicationLocalJetStreamAllocation>();
  for (const allocation of allocations) {
    const selected = snapshotLocalFixedCapacityAllocation(allocation, 'LOCAL_JETSTREAM_PHYSICAL_ALLOCATION_INVALID');
    assertAllocation(selected);
    if (captured.has(selected.implementationId)) throw new Error('LOCAL_JETSTREAM_ALLOCATION_DUPLICATE');
    captured.set(selected.implementationId, selected);
  }
  return {
    id: '@archimancy/deployment-compiler/providers/nats-jetstream',
    providers: [{ package: '@archimancy/archimancy', export: 'EventLog.jetStream', version: '0.1.0' }],
    contribute(implementation, dependencies) {
      const allocation = captured.get(implementation.id);
      const config = implementation.configuration;
      if (!allocation || allocation.configurationDigest !== implementation.identity.configurationDigest
        || implementation.lifecycle !== 'application' || dependencies.length
        || !isLocalJsonObject(config)
        || config.kind !== 'nats-jetstream' || config.provision === false) {
        throw new Error('LOCAL_JETSTREAM_SELECTED_BINDING_INVALID');
      }
      // The local single-server profile must not silently ignore auth, external
      // endpoints or Kubernetes-only sizing/placement declarations.
      if ((config.storageSize !== undefined && (config.storageSize !== '1Gi' || !allocation.fixedCapacityBacking))
        || (allocation.fixedCapacityBacking !== undefined && config.storageSize !== '1Gi')) {
        throw new Error(`LOCAL_JETSTREAM_CONFIGURATION_UNSUPPORTED: implementation=${implementation.id} field=storageSize requires=capacity-backed-durable-volume`);
      }
      if (Object.keys(config).some(key => ![
        'kind', 'name', 'namespace', 'provision', 'stream', 'subjectPrefix',
        'streamOwnership', 'streamRetentionPolicy', 'pvcRetentionPolicy', 'replicas', 'storageSize',
      ].includes(key)) || (config.replicas !== undefined && config.replicas !== 1)
        || (config.streamOwnership !== undefined && config.streamOwnership !== 'application')
        || (config.pvcRetentionPolicy !== undefined && config.pvcRetentionPolicy !== 'retain')) {
        throw new Error('LOCAL_JETSTREAM_CONFIGURATION_UNSUPPORTED');
      }
      const stream = config.stream ?? 'ARCHIMANCY_EVENTS';
      const subjectPrefix = config.subjectPrefix ?? 'archimancy';
      if (typeof stream !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(stream)
        || !applicationJetStreamSubjectPrefixIsValid(subjectPrefix)
        || (config.streamRetentionPolicy !== undefined && !['retain', 'delete'].includes(String(config.streamRetentionPolicy)))) {
        throw new Error('LOCAL_JETSTREAM_STREAM_CONFIGURATION_INVALID');
      }
      return applicationLocalJetStreamResourcePlan(allocation, { stream, subjectPrefix,
        streamRetentionPolicy: config.streamRetentionPolicy === 'delete' ? 'delete' : 'retain' });
    },
  };
}

export function applicationLocalJetStreamResourcePlan(
  allocation: ApplicationLocalJetStreamAllocation,
  stream: { readonly stream: string; readonly subjectPrefix: string; readonly streamRetentionPolicy: 'retain' | 'delete' },
): ApplicationDeploymentContribution {
  assertAllocation(allocation);
  if (!/^[A-Za-z0-9_-]+$/u.test(stream.stream)
    || !applicationJetStreamSubjectPrefixIsValid(stream.subjectPrefix)
    || !['retain', 'delete'].includes(stream.streamRetentionPolicy)) {
    throw new Error('LOCAL_JETSTREAM_STREAM_CONFIGURATION_INVALID');
  }
  const provider = { interface: 'EventLog', implementation: 'alchemy-docker-jetstream', version: '1' } as const;
  const scope = localDockerScope(allocation.context);
  const node = createLocalExternalProviderNodeFactory({ implementationId: allocation.implementationId, provider, scope });
  const fixed = allocation.fixedCapacityBacking === undefined ? undefined : applicationLocalFixedCapacityPlan({
    implementationId: allocation.implementationId, context: allocation.context,
    backing: allocation.fixedCapacityBacking, deletion: 'retain',
    provider,
  });
  const volume = node('data', 'alchemy/Docker/Volume', { context: allocation.context, name: allocation.volumeName, driver: 'local',
    ...(allocation.fixedCapacityBacking ? { driverOpts: applicationLocalFixedCapacityDriverOptions(allocation.fixedCapacityBacking) } : {}) }, 'name', 'retain');
  const container = node('container', 'alchemy/Docker/Container', {
    context: allocation.context, name: allocation.containerName, image: allocation.image, port: allocation.port,
    ...stream,
  });
  const ownedStream = applicationJetStreamDeploymentPlan({ implementationId: allocation.implementationId,
    servers: [`nats://127.0.0.1:${allocation.port}`], stream: stream.stream, subjectPrefix: stream.subjectPrefix,
    retention: stream.streamRetentionPolicy, ownershipId: applicationJetStreamDeploymentOwnershipId({
      implementationId: allocation.implementationId, stream: stream.stream, subjectPrefix: stream.subjectPrefix,
    }) });
  const streamNode = ownedStream.nodes[0];
  if (!streamNode) throw new Error('LOCAL_JETSTREAM_STREAM_CONTRIBUTION_INVALID');
  const contribution: ApplicationDeploymentContribution = {
    nodes: [...(fixed?.nodes ?? []), { ...volume, inputs: fixed?.volumeInputs ?? {} }, { ...container, inputs: { dataVolume: localOutputReference(volume, 'name') } }, streamNode],
    edges: [...(fixed?.edges ?? []), { from: volume.id, to: container.id, relationship: 'requiresOutput', output: 'name' },
      { from: container.id, to: streamNode.id, relationship: 'requiresReady' }],
    physicalClaims: [
      ...(fixed?.claims ?? []),
      { nodeId: volume.id, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Docker/Volume', identity: allocation.volumeName },
      { nodeId: container.id, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Docker/Container', identity: allocation.containerName },
      ...ownedStream.physicalClaims,
    ], compositionFragments: [],
  };
  canonicalJsonV1String(contribution);
  return contribution;
}

function assertAllocation(value: ApplicationLocalJetStreamAllocation): void {
  if (!value.implementationId || !isLocalSha256Digest(value.configurationDigest)
    || !isLocalContextName(value.context)
    || !isLocalPhysicalName(value.containerName)
    || !isLocalPhysicalName(value.volumeName)
    || !/^[^\s@]+@sha256:[a-f0-9]{64}$/u.test(value.image)
    || !isLocalPort(value.port)) {
    throw new Error('LOCAL_JETSTREAM_PHYSICAL_ALLOCATION_INVALID');
  }
}
