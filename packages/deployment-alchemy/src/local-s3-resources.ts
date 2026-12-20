import { digestApplicationDeploymentValue, localSeaweedFsImage, type ApplicationDeploymentNode,
  type ApplicationDeploymentEdge, type ApplicationDeploymentPhysicalResourceClaim } from '@archimancy/deployment-contract';
import { Container, type ContainerProps } from 'alchemy/Docker/Container';
import { Volume, type VolumeProps } from 'alchemy/Docker/Volume';
import { destroy, retain } from 'alchemy/RemovalPolicy';
import * as Effect from 'effect/Effect';
import * as Output from 'alchemy/Output';
import { ApplicationLocalS3Readiness } from './local-s3-readiness.js';
import { applicationLocalFixedCapacityPrefixProps } from './local-fixed-capacity-plan-props.js';
import { applicationLocalFixedCapacityResources } from './local-fixed-capacity-resources.js';

interface Contribution {
  readonly nodes: readonly ApplicationDeploymentNode[];
  readonly edges: readonly ApplicationDeploymentEdge[];
  readonly physicalClaims?: readonly ApplicationDeploymentPhysicalResourceClaim[];
  readonly compositionFragments: readonly unknown[];
}

/** Checked resource properties contain only selected public values and private references. */
export function applicationLocalObjectStorageResourceProps(contribution: Contribution, reopen = false) {
  const bounded = contribution.nodes.length === 5;
  const [volume, container, ready] = contribution.nodes.slice(bounded ? 2 : 0);
  if (![3, 5].includes(contribution.nodes.length) || contribution.compositionFragments.length
    || volume?.kind !== 'externalProvider' || container?.kind !== 'externalProvider' || ready?.kind !== 'externalProvider'
    || volume.spec.resourceType !== 'alchemy/Docker/Volume' || container.spec.resourceType !== 'alchemy/Docker/Container'
    || ready.spec.resourceType !== 'alchemy/Local/S3Readiness'
    || [volume, container, ready].some(node => node.provider.implementation !== 'alchemy-docker-local-s3'
      || node.provider.interface !== 'ObjectStorage' || node.provider.version !== '1' || node.contractVersion !== 1
      || node.lifecycle.ownership !== 'application' || node.lifecycle.adoption !== 'createOnly'
      || Object.keys(node.source).length || digestApplicationDeploymentValue(node.capabilities) !== digestApplicationDeploymentValue({ strategies: ['direct'], alchemy: true })
      || digestApplicationDeploymentValue(node.outputs) !== digestApplicationDeploymentValue([{ name: 'name', type: 'string', sensitivity: 'public', persistence: 'state' }])
      || node.spec.controller !== (node.spec.resourceType === 'alchemy/Local/S3Readiness' ? 'alchemy/Local' : 'alchemy/Docker'))
    || (!bounded && Object.keys(volume.inputs).length) || Object.keys(ready.inputs).length) {
    throw new Error('LOCAL_OBJECT_STORAGE_NATIVE_CONTRIBUTION_INVALID');
  }
  const data = object(volume.spec.configuration), server = object(container.spec.configuration), readiness = object(ready.spec.configuration);
  const keys = ['artifactDirectory', 'bucket', 'context', 'credentialsName', 'credentialsNamespace', 'image', 'name', 'port', 'region', 'retention'];
  if (!data || !server || !readiness
    || Object.keys(data).sort().join(',') !== (bounded ? 'context,driver,driverOpts,name' : 'context,driver,name')
    || Object.keys(server).sort().join(',') !== [...keys, ...(server.prefix === undefined ? [] : ['prefix'])].sort().join(',')
    || Object.keys(readiness).sort().join(',') !== 'artifactDirectory,context,endpoint,name,region'
    || data.driver !== 'local' || data.context !== server.context
    || typeof data.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(data.name)
    || typeof server.context !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(server.context)
    || typeof server.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(server.name)
    || server.image !== localSeaweedFsImage || typeof server.port !== 'number' || !Number.isSafeInteger(server.port)
    || server.port < 1 || server.port > 65535
    || typeof server.artifactDirectory !== 'string' || !server.artifactDirectory.startsWith('/')
    || server.artifactDirectory === '/' || /[\r\n\0:]/u.test(server.artifactDirectory)
    || server.artifactDirectory.split('/').some(part => part === '.' || part === '..')
    || typeof server.bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u.test(server.bucket)
    || typeof server.region !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(server.region)
    || (server.retention !== 'retain' && server.retention !== 'delete')
    || typeof server.credentialsName !== 'string' || typeof server.credentialsNamespace !== 'string'
    || (server.prefix !== undefined && (typeof server.prefix !== 'string' || /[\r\n\0]/u.test(server.prefix)))) {
    throw new Error('LOCAL_OBJECT_STORAGE_NATIVE_CONFIGURATION_INVALID');
  }
  const implementationId = volume.id.endsWith('.data') ? volume.id.slice(0, -5) : '';
  const endpoint = `http://127.0.0.1:${server.port}`;
  const scope = digestApplicationDeploymentValue({ provider: 'alchemy/Docker', context: server.context });
  const fixed = applicationLocalFixedCapacityPrefixProps({ nodes: contribution.nodes, implementationId,
    context: server.context, deletion: server.retention,
    provider: { interface: 'ObjectStorage', implementation: 'alchemy-docker-local-s3', version: '1' } });
  if (digestApplicationDeploymentValue(data.driverOpts ?? null) !== digestApplicationDeploymentValue(fixed?.driverOpts ?? null)) {
    throw new Error('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
  }
  const expectedInputs = { dataVolume: { kind: 'output', nodeId: volume.id, output: 'name', sensitivity: 'public', persistence: 'state' } };
  const expectedEdges = [...(fixed?.edges ?? []), { from: volume.id, to: container.id, relationship: 'requiresOutput', output: 'name' },
    { from: container.id, to: ready.id, relationship: 'requiresReady' }];
  const claims = [
    ...(fixed?.claims ?? []),
    { nodeId: volume.id, connectionDigest: scope, resourceType: 'alchemy/Docker/Volume', identity: data.name },
    { nodeId: container.id, connectionDigest: scope, resourceType: 'alchemy/Docker/Container', identity: server.name },
    { nodeId: ready.id, connectionDigest: scope, resourceType: 'alchemy/Local/S3Readiness', identity: `${server.name}/${server.bucket}` },
  ];
  if (!implementationId || container.id !== `${implementationId}.container` || ready.id !== `${implementationId}.bucket-ready`
    || volume.lifecycle.deletion !== server.retention || container.lifecycle.deletion !== 'delete' || ready.lifecycle.deletion !== 'delete'
    || digestApplicationDeploymentValue(volume.inputs) !== digestApplicationDeploymentValue(fixed?.volumeInputs ?? {})
    || digestApplicationDeploymentValue(container.inputs) !== digestApplicationDeploymentValue(expectedInputs)
    || digestApplicationDeploymentValue(contribution.edges) !== digestApplicationDeploymentValue(expectedEdges)
    || digestApplicationDeploymentValue(contribution.physicalClaims) !== digestApplicationDeploymentValue(claims)
    || digestApplicationDeploymentValue(readiness) !== digestApplicationDeploymentValue({ context: server.context,
      name: server.bucket, endpoint, region: server.region, artifactDirectory: server.artifactDirectory })
    || [volume, container, ready].some(node => node.scope.connectionDigest !== scope
      || node.configurationDigest !== digestApplicationDeploymentValue(node.spec.configuration))) {
    throw new Error('LOCAL_OBJECT_STORAGE_NATIVE_IDENTITY_INVALID');
  }
  const props: ContainerProps = { context: server.context, name: server.name, image: server.image,
    command: ['mini', '-dir=/data', '-s3.config=/run/archimancy/s3.json', ...(reopen ? [] : [`-bucket=${server.bucket}`]),
      '-admin.ui=false', '-webdav=false', '-s3.iam=false', '-s3.port.iceberg=0'],
    ports: [{ external: `127.0.0.1:${server.port}`, internal: 8333, protocol: 'tcp' }],
    networks: [{ name: 'bridge' }], start: true, restart: 'no', removeOnExit: false, stopTimeout: '30 seconds' };
  const volumeProps: VolumeProps = { context: server.context, name: data.name, driver: 'local', ...(fixed ? { driverOpts: { ...fixed.driverOpts } } : {}) };
  const retention: 'retain' | 'delete' = server.retention;
  return { implementationId, volumeNodeId: volume.id, containerNodeId: container.id, readinessNodeId: ready.id,
    container: props, volume: volumeProps, endpoint, bucket: server.bucket, region: server.region,
    artifactDirectory: server.artifactDirectory, retention,
    ...(fixed ? { fixedCapacityBacking: fixed.backing, backingImageNodeId: fixed.imageNodeId, backingMountNodeId: fixed.mountNodeId } : {}),
    ...(typeof server.prefix === 'string' ? { prefix: server.prefix } : {}) };
}

/** Declare volume, credential-file mounts and authenticated readiness in the existing root. */
export function applicationLocalObjectStorageResourcesFromPlan(contribution: Contribution, reopen = false) {
  const props = applicationLocalObjectStorageResourceProps(contribution, reopen);
  const selectedBacking = props.fixedCapacityBacking;
  const imageNodeId = props.backingImageNodeId, mountNodeId = props.backingMountNodeId;
  if (selectedBacking && (!imageNodeId || !mountNodeId)) throw new Error('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
  return Effect.gen(function* () {
    const backing = selectedBacking && imageNodeId && mountNodeId
      ? yield* applicationLocalFixedCapacityResources({ image: imageNodeId, mount: mountNodeId }, {
        bindingId: props.implementationId, imagePath: selectedBacking.imagePath,
        mountPath: selectedBacking.mountPath, capacityBytes: selectedBacking.capacityBytes, deletion: props.retention,
      }) : undefined;
    const volume = yield* Volume(props.volumeNodeId, { ...props.volume,
      ...(backing && selectedBacking ? { driverOpts: { ...props.volume.driverOpts,
        device: Output.map(backing.mount.mountPath, actualPath => {
          if (actualPath !== selectedBacking.mountPath) throw new Error('LOCAL_FIXED_CAPACITY_MOUNT_OUTPUT_INVALID');
          return actualPath;
        }),
      } } : {}),
    }).pipe(props.retention === 'retain' ? retain() : destroy());
    const container = yield* Container(props.containerNodeId, { ...props.container, volumes: [
      { hostPath: volume.name, containerPath: '/data' },
      { hostPath: `${props.artifactDirectory}/s3.json`, containerPath: '/run/archimancy/s3.json', readOnly: true },
      { hostPath: `${props.artifactDirectory}/entrypoint.sh`, containerPath: '/entrypoint.sh', readOnly: true },
    ] }).pipe(destroy());
    const readiness = yield* ApplicationLocalS3Readiness(props.readinessNodeId, { bucket: props.bucket,
      endpoint: props.endpoint, region: props.region, artifactDirectory: props.artifactDirectory,
      containerId: container.id });
    return { volume, container, readiness, ...(backing ? { backing } : {}) };
  });
}

function object(value: unknown): Record<string, unknown> | undefined { return isObject(value) ? value : undefined; }
function isObject(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
