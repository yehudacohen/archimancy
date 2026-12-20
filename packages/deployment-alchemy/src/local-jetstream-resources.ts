import { digestApplicationDeploymentValue, applicationJetStreamDeploymentPlan, applicationJetStreamDeploymentOwnershipId, applicationJetStreamSubjectPrefixIsValid,
  type ApplicationJetStreamDeploymentInput, type ApplicationDeploymentNode,
  type ApplicationDeploymentEdge, type ApplicationDeploymentPhysicalResourceClaim,
  type ApplicationLocalFixedCapacityBacking } from '@archimancy/deployment-contract';
import { Container, type ContainerProps } from 'alchemy/Docker/Container';
import { Volume, type VolumeProps } from 'alchemy/Docker/Volume';
import { destroy, retain } from 'alchemy/RemovalPolicy';
import * as Output from 'alchemy/Output';
import * as Effect from 'effect/Effect';
import { ApplicationJetStreamStream } from './jetstream-stream.js';
import { applicationLocalFixedCapacityPrefixProps } from './local-fixed-capacity-plan-props.js';
import { applicationLocalFixedCapacityResources } from './local-fixed-capacity-resources.js';

interface JetStreamContribution {
  readonly nodes: readonly ApplicationDeploymentNode[];
  readonly edges: readonly ApplicationDeploymentEdge[];
  readonly physicalClaims?: readonly ApplicationDeploymentPhysicalResourceClaim[];
  readonly compositionFragments: readonly unknown[];
}

/** Native declaration only. The API claim, common Docker fence and readiness own execution. */
export function applicationLocalJetStreamResourceProps(contribution: JetStreamContribution): {
  readonly implementationId: string;
  readonly volumeNodeId: string;
  readonly containerNodeId: string;
  readonly volume: VolumeProps;
  readonly container: ContainerProps;
  readonly endpoint: string;
  readonly stream: string;
  readonly subjectPrefix: string;
  readonly streamRetentionPolicy: 'retain' | 'delete';
  readonly streamNodeId: string;
  readonly streamInput: ApplicationJetStreamDeploymentInput;
  readonly fixedCapacityBacking?: ApplicationLocalFixedCapacityBacking;
  readonly backingImageNodeId?: string; readonly backingMountNodeId?: string;
} {
  const bounded = contribution.nodes.length === 5;
  const [volume, container, streamNode] = contribution.nodes.slice(bounded ? 2 : 0);
  if (![3, 5].includes(contribution.nodes.length) || contribution.compositionFragments.length
    || volume?.kind !== 'externalProvider' || container?.kind !== 'externalProvider'
    || streamNode?.kind !== 'externalProvider'
    || volume.spec.resourceType !== 'alchemy/Docker/Volume' || container.spec.resourceType !== 'alchemy/Docker/Container'
    || volume.provider.implementation !== 'alchemy-docker-jetstream' || container.provider.implementation !== 'alchemy-docker-jetstream') {
    throw new Error('LOCAL_JETSTREAM_NATIVE_CONTRIBUTION_INVALID');
  }
  const data = volume.spec.configuration, server = container.spec.configuration;
  if (!configurationObject(data) || !configurationObject(server)
    || Object.keys(data).sort().join(',') !== (bounded ? 'context,driver,driverOpts,name' : 'context,driver,name')
    || Object.keys(server).sort().join(',') !== 'context,image,name,port,stream,streamRetentionPolicy,subjectPrefix'
    || typeof data.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(data.name)
    || data.driver !== 'local' || data.context !== server.context
    || typeof server.context !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(server.context)
    || typeof server.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(server.name)
    || typeof server.image !== 'string' || !/^[^\s@]+@sha256:[a-f0-9]{64}$/u.test(server.image)
    || typeof server.port !== 'number' || !Number.isSafeInteger(server.port) || server.port < 1 || server.port > 65535
    || typeof server.stream !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(server.stream)
    || !applicationJetStreamSubjectPrefixIsValid(server.subjectPrefix)
    || (server.streamRetentionPolicy !== 'retain' && server.streamRetentionPolicy !== 'delete')) {
    throw new Error('LOCAL_JETSTREAM_NATIVE_CONFIGURATION_INVALID');
  }
  const implementationId = volume.id.endsWith('.data') ? volume.id.slice(0, -'.data'.length) : '';
  if (!implementationId || container.id !== `${implementationId}.container` || streamNode.id !== `${implementationId}.stream`) {
    throw new Error('LOCAL_JETSTREAM_NATIVE_IDENTITY_INVALID');
  }
  const fixed = applicationLocalFixedCapacityPrefixProps({ nodes: contribution.nodes, implementationId,
    context: server.context, deletion: 'retain',
    provider: { interface: 'EventLog', implementation: 'alchemy-docker-jetstream', version: '1' } });
  if (digestApplicationDeploymentValue(data.driverOpts ?? null) !== digestApplicationDeploymentValue(fixed?.driverOpts ?? null)) {
    throw new Error('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
  }
  const scope = digestApplicationDeploymentValue({ provider: 'alchemy/Docker', context: server.context });
  const streamInput: ApplicationJetStreamDeploymentInput = { implementationId,
    servers: [`nats://127.0.0.1:${server.port}`], stream: server.stream, subjectPrefix: server.subjectPrefix,
    retention: server.streamRetentionPolicy, ownershipId: applicationJetStreamDeploymentOwnershipId({
      implementationId, stream: server.stream, subjectPrefix: server.subjectPrefix,
    }) };
  const expectedStream = applicationJetStreamDeploymentPlan(streamInput);
  const expected = {
    edge: [...(fixed?.edges ?? []), { from: volume.id, to: container.id, relationship: 'requiresOutput', output: 'name' },
      { from: container.id, to: streamNode.id, relationship: 'requiresReady' }],
    inputs: { dataVolume: { kind: 'output', nodeId: volume.id, output: 'name', sensitivity: 'public', persistence: 'state' } },
    claims: [
      ...(fixed?.claims ?? []),
      { nodeId: volume.id, connectionDigest: scope, resourceType: 'alchemy/Docker/Volume', identity: data.name },
      { nodeId: container.id, connectionDigest: scope, resourceType: 'alchemy/Docker/Container', identity: server.name },
      ...expectedStream.physicalClaims,
    ],
  };
  if (digestApplicationDeploymentValue(volume.inputs) !== digestApplicationDeploymentValue(fixed?.volumeInputs ?? {})
    || volume.scope.connectionDigest !== scope || container.scope.connectionDigest !== scope
    || volume.configurationDigest !== digestApplicationDeploymentValue(data)
    || container.configurationDigest !== digestApplicationDeploymentValue(server)
    || volume.lifecycle.ownership !== 'application' || container.lifecycle.ownership !== 'application'
    || volume.lifecycle.deletion !== 'retain' || container.lifecycle.deletion !== 'delete'
    || digestApplicationDeploymentValue(contribution.edges) !== digestApplicationDeploymentValue(expected.edge)
    || digestApplicationDeploymentValue(container.inputs) !== digestApplicationDeploymentValue(expected.inputs)
    || digestApplicationDeploymentValue(contribution.physicalClaims) !== digestApplicationDeploymentValue(expected.claims)
    || digestApplicationDeploymentValue(streamNode) !== digestApplicationDeploymentValue(expectedStream.nodes[0])) {
    throw new Error('LOCAL_JETSTREAM_NATIVE_IDENTITY_INVALID');
  }
  return {
    implementationId, volumeNodeId: volume.id, containerNodeId: container.id,
    volume: { context: server.context, name: data.name, driver: 'local', ...(fixed ? { driverOpts: { ...fixed.driverOpts } } : {}) },
    container: { context: server.context, name: server.name, image: server.image,
      command: ['-js', '-sd', '/data'],
      ports: [{ external: `127.0.0.1:${server.port}`, internal: 4222, protocol: 'tcp' }],
      networks: [{ name: 'bridge' }], start: true, restart: 'no', removeOnExit: false, stopTimeout: '30 seconds' },
    endpoint: `nats://127.0.0.1:${server.port}`, stream: server.stream,
    subjectPrefix: server.subjectPrefix, streamRetentionPolicy: server.streamRetentionPolicy,
    streamNodeId: streamNode.id, streamInput,
    ...(fixed ? { fixedCapacityBacking: fixed.backing, backingImageNodeId: fixed.imageNodeId, backingMountNodeId: fixed.mountNodeId } : {}),
  };
}

/** Reuse upstream lifecycle providers inside the already claimed application root. */
export function applicationLocalJetStreamResourcesFromPlan(contribution: JetStreamContribution) {
  const props = applicationLocalJetStreamResourceProps(contribution);
  const selectedBacking = props.fixedCapacityBacking;
  const imageNodeId = props.backingImageNodeId, mountNodeId = props.backingMountNodeId;
  if (selectedBacking && (!imageNodeId || !mountNodeId)) throw new Error('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
  return Effect.gen(function* () {
    const backing = selectedBacking && imageNodeId && mountNodeId
      ? yield* applicationLocalFixedCapacityResources({ image: imageNodeId, mount: mountNodeId }, {
        bindingId: props.implementationId, imagePath: selectedBacking.imagePath,
        mountPath: selectedBacking.mountPath, capacityBytes: selectedBacking.capacityBytes, deletion: 'retain',
      }) : undefined;
    const volume = yield* Volume(props.volumeNodeId, { ...props.volume,
      ...(backing && selectedBacking ? { driverOpts: { ...props.volume.driverOpts,
        device: Output.map(backing.mount.mountPath, actualPath => {
          if (actualPath !== selectedBacking.mountPath) throw new Error('LOCAL_FIXED_CAPACITY_MOUNT_OUTPUT_INVALID');
          return actualPath;
        }),
      } } : {}),
    }).pipe(retain());
    const container = yield* Container(props.containerNodeId, {
      ...props.container, volumes: [{ hostPath: volume.name, containerPath: '/data' }],
    }).pipe(destroy());
    const desiredStream = ApplicationJetStreamStream(props.streamNodeId, {
      servers: [Output.map(container.id, () => props.endpoint)],
      stream: props.streamInput.stream, subjectPrefix: props.streamInput.subjectPrefix,
      ownershipId: props.streamInput.ownershipId,
    });
    const stream = yield* desiredStream.pipe(props.streamRetentionPolicy === 'retain' ? retain() : destroy());
    return { volume, container, stream, ...(backing ? { backing } : {}) };
  });
}

function configurationObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
