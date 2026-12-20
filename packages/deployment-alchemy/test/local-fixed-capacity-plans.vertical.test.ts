import { describe, expect, it } from 'vitest';
import { app, EventLog, ObjectStorage } from '../../archimancy/src/index.js';
import { applicationLocalFixedCapacityBacking, localSeaweedFsImage, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { applicationLocalJetStreamContributor, applicationLocalObjectStorageContributor,
  compileApplicationImplementationExecutionRequirements,
  type ApplicationLocalJetStreamAllocation, type ApplicationLocalObjectStorageAllocation } from '../../deployment-compiler/src/implementation-contributions.js';
import { applicationLocalJetStreamResourceProps } from '../src/local-jetstream-resources.js';
import { applicationLocalObjectStorageResourceProps } from '../src/local-s3-resources.js';

function natsFixture(size?: string, capacity = true, storageClassName?: string) {
  const desiredSize = arguments.length === 0 ? '1Gi' : size;
  const application = app('neutral-fixed-events');
  application.profile('local', profile => profile.provide(EventLog, EventLog.jetStream({ stream: 'RETAINED', subjectPrefix: 'neutral.retained',
    ...(desiredSize === undefined ? {} : { storageSize: desiredSize }), ...(storageClassName === undefined ? {} : { storageClassName }) })));
  const plan = application.implementationPlan('local'), implementation = plan.implementations[0];
  if (!implementation) throw new Error('Missing genuine selected EventLog.');
  const allocation: ApplicationLocalJetStreamAllocation = { implementationId: implementation.id,
    configurationDigest: implementation.identity.configurationDigest, context: 'inert-daemon', image: `nats@sha256:${'a'.repeat(64)}`,
    containerName: 'neutral-nats', volumeName: 'neutral-nats-data', port: 24222,
    ...(capacity ? { fixedCapacityBacking: { ...applicationLocalFixedCapacityBacking('/private/neutral-owned', implementation.id, 'darwin-apfs-sparseimage-1gi') } } : {}) };
  const contributor = applicationLocalJetStreamContributor([allocation]);
  return { allocation, compile() {
    const contribution = compileApplicationImplementationExecutionRequirements(plan, [contributor]).artifact.contributions[0]?.contribution;
    if (!contribution) throw new Error('Missing NATS contribution.'); return contribution;
  } };
}
function s3Fixture(size?: string, capacity = true, storageClassName?: string) {
  const desiredSize = arguments.length === 0 ? '1Gi' : size;
  const application = app('neutral-fixed-objects');
  application.profile('local', profile => profile.provide(ObjectStorage, ObjectStorage.s3({ bucket: 'neutral-fixed-objects', region: 'us-east-1',
    forcePathStyle: true, ownership: 'direct-provisioned', retention: 'retain',
    credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-object-credentials', namespace: 'neutral-system' },
    provisioning: { kind: 'local-s3', enabled: true, ...(desiredSize === undefined ? {} : { storageSize: desiredSize }),
      ...(storageClassName === undefined ? {} : { storageClassName }) } })));
  const plan = application.implementationPlan('local'), implementation = plan.implementations[0];
  if (!implementation) throw new Error('Missing genuine selected S3.');
  const allocation: ApplicationLocalObjectStorageAllocation = { implementationId: implementation.id,
    configurationDigest: implementation.identity.configurationDigest, context: 'inert-daemon', image: localSeaweedFsImage,
    containerName: 'neutral-objects', volumeName: 'neutral-objects-data', port: 28333, artifactDirectory: '/private/neutral-object-artifacts',
    ...(capacity ? { fixedCapacityBacking: { ...applicationLocalFixedCapacityBacking('/private/neutral-owned', implementation.id, 'darwin-apfs-sparseimage-1gi') } } : {}) };
  const contributor = applicationLocalObjectStorageContributor([allocation]);
  return { allocation, compile() {
    const contribution = compileApplicationImplementationExecutionRequirements(plan, [contributor]).artifact.contributions[0]?.contribution;
    if (!contribution) throw new Error('Missing S3 contribution.'); return contribution;
  } };
}

describe('provisional native named-volume capacity plans', () => {
  it.each(['nats', 's3'])('captures one exact 1Gi backing for %s and lowers the selected named-volume properties', kind => {
    const fixture = kind === 'nats' ? natsFixture() : s3Fixture();
    const expectedBacking = fixture.allocation.fixedCapacityBacking;
    if (!expectedBacking) throw new Error('Expected declared backing.');
    const immutableMount = expectedBacking.mountPath;
    Object.assign(expectedBacking, { mountPath: '/private/foreign/mount', capacityBytes: 1 });
    const contribution = fixture.compile();
    expect(contribution.nodes).toHaveLength(5);
    expect(contribution.nodes.map(node => node.spec.resourceType)).toEqual([
      'alchemy/Local/FixedCapacityImage', 'alchemy/Local/FixedCapacityMount', 'alchemy/Docker/Volume', 'alchemy/Docker/Container',
      kind === 'nats' ? 'alchemy/JetStream/Stream' : 'alchemy/Local/S3Readiness',
    ]);
    expect(contribution.nodes[0]?.lifecycle.deletion).toBe('retain');
    expect(contribution.nodes[1]?.lifecycle.deletion).toBe('delete');
    expect(contribution.nodes[2]?.lifecycle.deletion).toBe('retain');
    expect(contribution.nodes[2]?.spec.configuration).toMatchObject({ driver: 'local', driverOpts: { type: 'none', o: 'bind', device: immutableMount } });
    const props = kind === 'nats' ? applicationLocalJetStreamResourceProps(contribution) : applicationLocalObjectStorageResourceProps(contribution);
    expect(props.volume.driverOpts).toEqual({ type: 'none', o: 'bind', device: immutableMount });
    expect(props.fixedCapacityBacking?.capacityBytes).toBe(1073741824);
    expect(props.fixedCapacityBacking?.sectors).toBe(2097152);
    expect(props.backingImageNodeId).toBe(contribution.nodes[0]?.id);
    expect(props.backingMountNodeId).toBe(contribution.nodes[1]?.id);
  });
  it.each(['nats', 's3'])('preserves the original 2Gi refusal and rejects missing size/backing and class override for %s', kind => {
    const fixture = kind === 'nats' ? natsFixture : s3Fixture;
    for (const size of ['2Gi', '256Mi', '1024Mi']) expect(() => fixture(size).compile()).toThrow('CONFIGURATION_UNSUPPORTED');
    expect(() => fixture(undefined, true).compile()).toThrow('CONFIGURATION_UNSUPPORTED');
    expect(() => fixture('1Gi', false).compile()).toThrow('CONFIGURATION_UNSUPPORTED');
    expect(() => fixture('1Gi', true, 'local-path').compile()).toThrow('CONFIGURATION_UNSUPPORTED');
    // Existing legacy unsized plans remain unsized and never allocate this backing.
    expect(fixture(undefined, false).compile().nodes).toHaveLength(3);
  });
  it.each(['nats', 's3'])('refuses changed backing nodes, edges, options and output bindings for %s', kind => {
    const contribution = (kind === 'nats' ? natsFixture() : s3Fixture()).compile();
    const lower = kind === 'nats' ? applicationLocalJetStreamResourceProps : applicationLocalObjectStorageResourceProps;
    const alteredNode = structuredClone(contribution);
    const image = alteredNode.nodes[0];
    if (image?.kind !== 'externalProvider') throw new Error('Expected backing image.');
    Object.assign(image, { lifecycle: { ...image.lifecycle, deletion: 'delete' } });
    expect(() => lower(alteredNode)).toThrow('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
    const alteredOptions = structuredClone(contribution), volume = alteredOptions.nodes[2];
    if (volume?.kind !== 'externalProvider' || !volume.spec.configuration) throw new Error('Expected owned named volume.');
    Object.assign(volume.spec.configuration, { driverOpts: { type: 'none', o: 'bind', device: '/private/foreign' } });
    Object.assign(volume, { configurationDigest: digestApplicationDeploymentValue(volume.spec.configuration) });
    expect(() => lower(alteredOptions)).toThrow('LOCAL_FIXED_CAPACITY_PLAN_INVALID');
    const missingEdge = { ...contribution, edges: contribution.edges.slice(1) };
    expect(() => lower(missingEdge)).toThrow('IDENTITY_INVALID');
    const alteredInput = structuredClone(contribution), data = alteredInput.nodes[2];
    if (data?.kind !== 'externalProvider') throw new Error('Expected data volume.');
    Object.assign(data, { inputs: {} });
    expect(() => lower(alteredInput)).toThrow('IDENTITY_INVALID');
  });
});
