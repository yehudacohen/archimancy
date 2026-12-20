import { canonicalJsonV1String } from '@archimancy/core';
import { localSeaweedFsImage, type ApplicationLocalObjectStorageAllocation, applicationLocalFixedCapacityPlan,
  applicationLocalFixedCapacityDriverOptions } from '@archimancy/deployment-contract';
import type { ApplicationImplementationPhysicalContributor } from './implementation-contributions.js';
import {
  createLocalExternalProviderNodeFactory,
  isLocalArtifactDirectory,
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

/** @experimental Pure resource contribution; no credential creation, Docker access or lifetime grant. */
export function applicationLocalObjectStorageContributor(
  allocations: readonly ApplicationLocalObjectStorageAllocation[],
): ApplicationImplementationPhysicalContributor {
  const captured = new Map<string, ApplicationLocalObjectStorageAllocation>();
  for (const allocation of allocations) {
    const selected = snapshotLocalFixedCapacityAllocation(allocation, 'LOCAL_OBJECT_STORAGE_PHYSICAL_ALLOCATION_INVALID');
    assertAllocation(selected);
    if (captured.has(selected.implementationId)) throw new Error('LOCAL_OBJECT_STORAGE_ALLOCATION_DUPLICATE');
    captured.set(selected.implementationId, selected);
  }
  return {
    id: '@archimancy/deployment-compiler/providers/object-storage',
    providers: [{ package: '@archimancy/archimancy', export: 'ObjectStorage.s3', version: '0.1.0' }],
    contribute(implementation, dependencies) {
      const allocation = captured.get(implementation.id), config = implementation.configuration;
      if (!allocation || allocation.configurationDigest !== implementation.identity.configurationDigest
        || implementation.lifecycle !== 'application' || dependencies.length || implementation.privateRuntime !== undefined || implementation.callableRuntime !== undefined
        || implementation.readiness !== 'archimancy.object-storage.s3.readiness/v1alpha1'
        || implementation.runtimeAdapter !== '@archimancy/runtime/object-storage-s3'
        || !isLocalJsonObject(config) || config.kind !== 's3' || config.ownership !== 'direct-provisioned'
        || config.enabled === false || !isLocalJsonObject(config.provisioning)
        || config.provisioning.kind !== 'local-s3' || config.provisioning.enabled === false) {
        throw new Error('LOCAL_OBJECT_STORAGE_SELECTED_BINDING_INVALID');
      }
      const provisioning = config.provisioning;
      if (provisioning.storageClassName !== undefined
        || (provisioning.storageSize !== undefined && (provisioning.storageSize !== '1Gi' || !allocation.fixedCapacityBacking))
        || (allocation.fixedCapacityBacking !== undefined && provisioning.storageSize !== '1Gi')) {
        throw new Error(`LOCAL_OBJECT_STORAGE_CONFIGURATION_UNSUPPORTED: ${implementation.id} requires=capacity-backed-durable-volume`);
      }
      if (Object.keys(config).some(key => !['kind', 'name', 'bucket', 'region', 'prefix', 'forcePathStyle',
        'credentialsSecret', 'ownership', 'retention', 'enabled', 'provisioning'].includes(key))
        || Object.keys(provisioning).some(key => !['kind', 'enabled', 'name', 'image', 'storageSize'].includes(key))
        || (provisioning.image !== undefined && provisioning.image !== allocation.image)
        || (config.forcePathStyle !== undefined && config.forcePathStyle !== true)
        || (config.retention !== undefined && config.retention !== 'retain' && config.retention !== 'delete')
        || typeof config.bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u.test(config.bucket)
        || config.bucket.includes('..') || /^\d+\.\d+\.\d+\.\d+$/u.test(config.bucket)
        || typeof config.region !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(config.region)
        || (config.prefix !== undefined && (typeof config.prefix !== 'string' || /[\r\n\0]/u.test(config.prefix)))) {
        throw new Error('LOCAL_OBJECT_STORAGE_CONFIGURATION_UNSUPPORTED');
      }
      const secret = config.credentialsSecret;
      if (!isLocalJsonObject(secret) || Object.keys(secret).sort().join(',') !== 'apiVersion,kind,name,namespace'
        || secret.apiVersion !== 'v1' || secret.kind !== 'Secret'
        || typeof secret.name !== 'string' || !/^[a-z0-9][a-z0-9.-]*$/u.test(secret.name)
        || typeof secret.namespace !== 'string' || !/^[a-z0-9][a-z0-9-]*$/u.test(secret.namespace)) {
        throw new Error('LOCAL_OBJECT_STORAGE_CREDENTIAL_IDENTITY_INVALID');
      }
      const retention: 'delete' | 'retain' = config.retention === 'delete' ? 'delete' : 'retain';
      const settings = { bucket: config.bucket, region: config.region,
        ...(typeof config.prefix === 'string' ? { prefix: config.prefix } : {}),
        credentialsName: secret.name, credentialsNamespace: secret.namespace,
        retention };
      const provider = { interface: 'ObjectStorage', implementation: 'alchemy-docker-local-s3', version: '1' } as const;
      const scope = localDockerScope(allocation.context);
      const node = createLocalExternalProviderNodeFactory({ implementationId: implementation.id, provider, scope });
      const fixed = allocation.fixedCapacityBacking === undefined ? undefined : applicationLocalFixedCapacityPlan({
        implementationId: implementation.id, context: allocation.context,
        backing: allocation.fixedCapacityBacking, deletion: settings.retention,
        provider,
      });
      const volume = node('data', 'alchemy/Docker/Volume', { context: allocation.context,
        name: allocation.volumeName, driver: 'local', ...(allocation.fixedCapacityBacking
          ? { driverOpts: applicationLocalFixedCapacityDriverOptions(allocation.fixedCapacityBacking) } : {}) }, 'name', settings.retention);
      const container = node('container', 'alchemy/Docker/Container', { context: allocation.context,
        name: allocation.containerName, image: allocation.image, port: allocation.port,
        artifactDirectory: allocation.artifactDirectory, ...settings });
      const ready = node('bucket-ready', 'alchemy/Local/S3Readiness', { context: allocation.context,
        name: config.bucket, endpoint: `http://127.0.0.1:${allocation.port}`, region: config.region,
        artifactDirectory: allocation.artifactDirectory });
      const contribution: ApplicationDeploymentContribution = {
        nodes: [...(fixed?.nodes ?? []), { ...volume, inputs: fixed?.volumeInputs ?? {} }, { ...container, inputs: { dataVolume: localOutputReference(volume, 'name') } }, ready],
        edges: [...(fixed?.edges ?? []), { from: volume.id, to: container.id, relationship: 'requiresOutput', output: 'name' },
          { from: container.id, to: ready.id, relationship: 'requiresReady' }],
        physicalClaims: [
          ...(fixed?.claims ?? []),
          { nodeId: volume.id, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Docker/Volume', identity: allocation.volumeName },
          { nodeId: container.id, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Docker/Container', identity: allocation.containerName },
          { nodeId: ready.id, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Local/S3Readiness', identity: `${allocation.containerName}/${config.bucket}` },
        ], compositionFragments: [],
      };
      canonicalJsonV1String(contribution);
      return contribution;
    },
  };
}

function assertAllocation(value: ApplicationLocalObjectStorageAllocation): void {
  if (!value.implementationId || !isLocalSha256Digest(value.configurationDigest)
    || !isLocalContextName(value.context)
    || value.image !== localSeaweedFsImage
    || !isLocalPhysicalName(value.containerName)
    || !isLocalPhysicalName(value.volumeName)
    || value.containerName === value.volumeName || !isLocalPort(value.port)
    || !isLocalArtifactDirectory(value.artifactDirectory)) {
    throw new Error('LOCAL_OBJECT_STORAGE_PHYSICAL_ALLOCATION_INVALID');
  }
}
