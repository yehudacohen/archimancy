import { canonicalJsonV1String } from '@archimancy/core';
import { type ApplicationLocalRivetEngineAllocation, localRivetEngineImage } from '@archimancy/deployment-contract';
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
} from './local-contribution-guards.js';
import type { ApplicationDeploymentContribution } from './types.js';

const provider = { interface: 'ActorRuntime', implementation: 'alchemy-docker-rivet-engine', version: '1' } as const;

/**
 * @experimental Pure resource contribution for an application-owned Rivet
 * engine on Local: a retained data volume, the pinned engine container, and a
 * readiness resource that configures the node pool workloads join. No token
 * creation, Docker access or lifetime grant happens here.
 */
export function applicationLocalRivetEngineContributor(
  allocations: readonly ApplicationLocalRivetEngineAllocation[],
): ApplicationImplementationPhysicalContributor {
  const captured = new Map<string, ApplicationLocalRivetEngineAllocation>();
  for (const allocation of allocations) {
    const selected = Object.freeze({ ...allocation });
    assertAllocation(selected);
    if (captured.has(selected.implementationId)) throw new Error('LOCAL_RIVET_ENGINE_ALLOCATION_DUPLICATE');
    captured.set(selected.implementationId, selected);
  }
  return {
    id: '@archimancy/deployment-compiler/providers/rivet-engine',
    providers: [{ package: '@archimancy/archimancy', export: 'ActorRuntime.rivet', version: '0.1.0' }],
    contribute(implementation, dependencies) {
      const allocation = captured.get(implementation.id), config = implementation.configuration;
      if (!allocation || allocation.configurationDigest !== implementation.identity.configurationDigest
        || implementation.lifecycle !== 'application' || dependencies.length
        || implementation.privateRuntime !== undefined || implementation.callableRuntime !== undefined
        || implementation.readiness !== 'archimancy.actor.rivet.readiness/v1alpha1'
        || implementation.runtimeAdapter !== '@archimancy/runtime-rivet/actor-runtime'
        || !isLocalJsonObject(config) || config.kind !== 'rivet-actors'
        || Object.keys(config).some(key => !['kind', 'namespace', 'pool'].includes(key))
        || typeof config.namespace !== 'string' || !label.test(config.namespace)
        || typeof config.pool !== 'string' || !label.test(config.pool)
        || allocation.additionalPools?.includes(config.pool)) {
        throw new Error('LOCAL_RIVET_ENGINE_SELECTED_BINDING_INVALID');
      }
      return applicationLocalRivetEngineResourcePlan(allocation, {
        namespace: config.namespace,
        pool: config.pool,
        ...(allocation.additionalPools?.length ? { additionalPools: allocation.additionalPools } : {}),
      });
    },
  };
}

/** The exact contribution for one allocation; workload lowering regenerates it to prove identity. */
export function applicationLocalRivetEngineResourcePlan(
  allocation: ApplicationLocalRivetEngineAllocation,
  settings: { readonly namespace: string; readonly pool: string; readonly additionalPools?: readonly string[] },
): ApplicationDeploymentContribution {
  assertAllocation(allocation);
  if (settings.additionalPools?.includes(settings.pool)) throw new Error('LOCAL_RIVET_ENGINE_SELECTED_BINDING_INVALID');
  const pools = settings.additionalPools?.length
    ? [...new Set([settings.pool, ...settings.additionalPools])].sort()
    : undefined;
  const scope = localDockerScope(allocation.context);
  const node = createLocalExternalProviderNodeFactory({ implementationId: allocation.implementationId, provider, scope });
  const endpoint = `http://127.0.0.1:${allocation.port}`;
  const volume = node('data', 'alchemy/Docker/Volume', { context: allocation.context, name: allocation.volumeName, driver: 'local' }, 'name', 'retain');
  const container = node('container', 'alchemy/Docker/Container', { context: allocation.context,
    name: allocation.containerName, image: allocation.image, port: allocation.port,
    artifactDirectory: allocation.artifactDirectory });
  const ready = node('engine-ready', 'alchemy/Local/RivetEngineReadiness', { context: allocation.context,
    name: allocation.containerName, endpoint, namespace: settings.namespace, pool: settings.pool,
    ...(pools ? { pools } : {}),
    artifactDirectory: allocation.artifactDirectory });
  const contribution: ApplicationDeploymentContribution = {
    nodes: [volume, { ...container, inputs: { dataVolume: localOutputReference(volume, 'name') } }, ready],
    edges: [{ from: volume.id, to: container.id, relationship: 'requiresOutput', output: 'name' },
      { from: container.id, to: ready.id, relationship: 'requiresReady' }],
    physicalClaims: [
      { nodeId: volume.id, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Docker/Volume', identity: allocation.volumeName },
      { nodeId: container.id, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Docker/Container', identity: allocation.containerName },
      { nodeId: ready.id, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Local/RivetEngineReadiness', identity: `${allocation.containerName}/${settings.pool}` },
    ], compositionFragments: [],
  };
  canonicalJsonV1String(contribution);
  return contribution;
}

const label = /^[a-z0-9][a-z0-9-]{0,62}$/u;

function assertAllocation(value: ApplicationLocalRivetEngineAllocation): void {
  if (!value.implementationId || !isLocalSha256Digest(value.configurationDigest)
    || !isLocalContextName(value.context)
    || value.image !== localRivetEngineImage
    || !isLocalPhysicalName(value.containerName)
    || !isLocalPhysicalName(value.volumeName)
    || value.containerName === value.volumeName || !isLocalPort(value.port)
    || !isLocalArtifactDirectory(value.artifactDirectory)
    || (value.additionalPools !== undefined && (!Array.isArray(value.additionalPools) || value.additionalPools.length === 0
      || value.additionalPools.some(pool => typeof pool !== 'string' || !label.test(pool))
      || new Set(value.additionalPools).size !== value.additionalPools.length
      || value.additionalPools.some((pool, index, pools) => index > 0 && String(pools[index - 1]) > pool)))) {
    throw new Error('LOCAL_RIVET_ENGINE_PHYSICAL_ALLOCATION_INVALID');
  }
}
