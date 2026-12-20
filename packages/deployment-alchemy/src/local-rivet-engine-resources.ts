import { digestApplicationDeploymentValue, localRivetEngineImage, type ApplicationDeploymentNode,
  type ApplicationDeploymentEdge, type ApplicationDeploymentPhysicalResourceClaim } from '@archimancy/deployment-contract';
import { Container, type ContainerProps } from 'alchemy/Docker/Container';
import { Volume, type VolumeProps } from 'alchemy/Docker/Volume';
import { destroy, retain } from 'alchemy/RemovalPolicy';
import * as Effect from 'effect/Effect';
import { ApplicationLocalRivetEngineReadiness } from './local-rivet-engine-readiness.js';

interface Contribution {
  readonly nodes: readonly ApplicationDeploymentNode[];
  readonly edges: readonly ApplicationDeploymentEdge[];
  readonly physicalClaims?: readonly ApplicationDeploymentPhysicalResourceClaim[];
  readonly compositionFragments: readonly unknown[];
}

const provider = { interface: 'ActorRuntime', implementation: 'alchemy-docker-rivet-engine', version: '1' };

/** Checked resource properties: selected public values and private file references only. */
export function applicationLocalRivetEngineResourceProps(contribution: Contribution) {
  const [volume, container, ready] = contribution.nodes;
  if (contribution.nodes.length !== 3 || contribution.compositionFragments.length
    || volume?.kind !== 'externalProvider' || container?.kind !== 'externalProvider' || ready?.kind !== 'externalProvider'
    || volume.spec.resourceType !== 'alchemy/Docker/Volume' || container.spec.resourceType !== 'alchemy/Docker/Container'
    || ready.spec.resourceType !== 'alchemy/Local/RivetEngineReadiness'
    || [volume, container, ready].some(node => digestApplicationDeploymentValue(node.provider) !== digestApplicationDeploymentValue(provider)
      || node.contractVersion !== 1 || node.lifecycle.ownership !== 'application' || node.lifecycle.adoption !== 'createOnly'
      || Object.keys(node.source).length || node.configurationDigest !== digestApplicationDeploymentValue(node.spec.configuration)
      || node.spec.controller !== (node.spec.resourceType === 'alchemy/Local/RivetEngineReadiness' ? 'alchemy/Local' : 'alchemy/Docker'))
    || Object.keys(volume.inputs).length || Object.keys(ready.inputs).length) {
    throw new Error('LOCAL_RIVET_ENGINE_NATIVE_CONTRIBUTION_INVALID');
  }
  const data = object(volume.spec.configuration), server = object(container.spec.configuration), readiness = object(ready.spec.configuration);
  const readinessKeys = readiness ? Object.keys(readiness).sort().join(',') : '';
  const rawPools = readiness?.pools;
  const readinessPools = rawPools === undefined ? undefined
    : Array.isArray(rawPools) && rawPools.length >= 2
      && rawPools.every((pool): pool is string => typeof pool === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/u.test(pool))
      && new Set(rawPools).size === rawPools.length
      && rawPools.every((pool, index) => index === 0 || String(rawPools[index - 1]) < pool)
      && typeof readiness?.pool === 'string' && rawPools.includes(readiness.pool)
      ? rawPools : null;
  if (!data || !server || !readiness
    || Object.keys(data).sort().join(',') !== 'context,driver,name'
    || Object.keys(server).sort().join(',') !== 'artifactDirectory,context,image,name,port'
    || (readinessKeys !== 'artifactDirectory,context,endpoint,name,namespace,pool'
      && readinessKeys !== 'artifactDirectory,context,endpoint,name,namespace,pool,pools')
    || readinessPools === null
    || data.driver !== 'local' || data.context !== server.context || readiness.context !== server.context
    || typeof data.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(data.name)
    || typeof server.context !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(server.context)
    || typeof server.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(server.name) || readiness.name !== server.name
    || server.image !== localRivetEngineImage || typeof server.port !== 'number' || !Number.isSafeInteger(server.port)
    || server.port < 1 || server.port > 65535 || readiness.endpoint !== `http://127.0.0.1:${server.port}`
    || typeof server.artifactDirectory !== 'string' || !server.artifactDirectory.startsWith('/')
    || server.artifactDirectory === '/' || /[\r\n\0:]/u.test(server.artifactDirectory)
    || server.artifactDirectory.split('/').some(part => part === '.' || part === '..')
    || readiness.artifactDirectory !== server.artifactDirectory
    || typeof readiness.namespace !== 'string' || typeof readiness.pool !== 'string') {
    throw new Error('LOCAL_RIVET_ENGINE_NATIVE_CONFIGURATION_INVALID');
  }
  const implementationId = volume.id.endsWith('.data') ? volume.id.slice(0, -5) : '';
  const scope = digestApplicationDeploymentValue({ provider: 'alchemy/Docker', context: server.context });
  const expectedInputs = { dataVolume: { kind: 'output', nodeId: volume.id, output: 'name', sensitivity: 'public', persistence: 'state' } };
  const expectedEdges = [{ from: volume.id, to: container.id, relationship: 'requiresOutput', output: 'name' },
    { from: container.id, to: ready.id, relationship: 'requiresReady' }];
  const claims = [
    { nodeId: volume.id, connectionDigest: scope, resourceType: 'alchemy/Docker/Volume', identity: data.name },
    { nodeId: container.id, connectionDigest: scope, resourceType: 'alchemy/Docker/Container', identity: server.name },
    { nodeId: ready.id, connectionDigest: scope, resourceType: 'alchemy/Local/RivetEngineReadiness', identity: `${server.name}/${readiness.pool}` },
  ];
  if (!implementationId || container.id !== `${implementationId}.container` || ready.id !== `${implementationId}.engine-ready`
    || volume.lifecycle.deletion !== 'retain' || container.lifecycle.deletion !== 'delete' || ready.lifecycle.deletion !== 'delete'
    || digestApplicationDeploymentValue(container.inputs) !== digestApplicationDeploymentValue(expectedInputs)
    || digestApplicationDeploymentValue(contribution.edges) !== digestApplicationDeploymentValue(expectedEdges)
    || digestApplicationDeploymentValue(contribution.physicalClaims) !== digestApplicationDeploymentValue(claims)
    || [volume, container, ready].some(node => node.scope.connectionDigest !== scope)) {
    throw new Error('LOCAL_RIVET_ENGINE_NATIVE_IDENTITY_INVALID');
  }
  const endpoint = `http://127.0.0.1:${server.port}`;
  // The admin token and topology come from the mounted private file; only
  // non-secret engine settings are container environment. Use the mounted
  // volume root for the log directory (the engine probes its free disk before
  // creating subdirectories) and bound disk budgets explicitly for Local dev.
  const containerProps: ContainerProps = { context: server.context, name: server.name, image: server.image,
    command: ['--config', '/run/archimancy/engine.json'],
    environment: {
      RIVET__STORAGE__LOG_DIRECTORY: '/var/lib/rivet',
      RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH: '/var/lib/rivet/objects',
      RIVET__STORAGE__AUTO_PROVISION_PARTITIONS: '1',
      RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES: String(512 * 1024 * 1024),
      RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES: String(256 * 1024 * 1024),
      RIVET__STORAGE__BALANCING__ENABLED: 'false',
      RIVET__TELEMETRY__ENABLED: 'false',
    },
    ports: [{ external: `127.0.0.1:${server.port}`, internal: 6420, protocol: 'tcp' }],
    networks: [{ name: 'bridge' }], start: true, restart: 'no', removeOnExit: false, stopTimeout: '30 seconds' };
  const volumeProps: VolumeProps = { context: server.context, name: data.name, driver: 'local' };
  return { implementationId, volumeNodeId: volume.id, containerNodeId: container.id, readinessNodeId: ready.id,
    container: containerProps, volume: volumeProps, endpoint, port: server.port, namespace: readiness.namespace, pool: readiness.pool,
    pools: readinessPools ?? [readiness.pool],
    artifactDirectory: server.artifactDirectory };
}

/** Declare the retained volume, the engine with its private configuration mount, and pool readiness in the existing root. */
export function applicationLocalRivetEngineResourcesFromPlan(contribution: Contribution) {
  const props = applicationLocalRivetEngineResourceProps(contribution);
  return Effect.gen(function* () {
    const volume = yield* Volume(props.volumeNodeId, props.volume).pipe(retain());
    const container = yield* Container(props.containerNodeId, { ...props.container, volumes: [
      { hostPath: volume.name, containerPath: '/var/lib/rivet' },
      { hostPath: `${props.artifactDirectory}/engine.json`, containerPath: '/run/archimancy/engine.json', readOnly: true },
    ] }).pipe(destroy());
    const readiness = yield* ApplicationLocalRivetEngineReadiness(props.readinessNodeId, { endpoint: props.endpoint,
      port: props.port, namespace: props.namespace, pool: props.pool, pools: props.pools, artifactDirectory: props.artifactDirectory, containerId: container.id });
    return { volume, container, readiness };
  });
}

function object(value: unknown): Record<string, unknown> | undefined { return isObject(value) ? value : undefined; }
function isObject(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
